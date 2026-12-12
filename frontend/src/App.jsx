import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, ArrowLeftRight, Building2, Check, ChevronDown, CircleDollarSign,
  ClipboardCheck, Droplets, Factory, LayoutDashboard, LoaderCircle, MapPinned,
  Menu, Plus, RefreshCw, ShieldCheck, X,
} from "lucide-react";
import { MapContainer, Marker, Polyline, TileLayer, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { errorMessage, getCached, post, put } from "./api.js";

const NAV = [
  { id: "overview", label: "Executive Overview", icon: LayoutDashboard },
  { id: "matcher", label: "Smart Supply Matcher", icon: ArrowLeftRight },
  { id: "quality", label: "Quality Passports", icon: ShieldCheck },
  { id: "demand", label: "Demand water", icon: Plus },
  { id: "map", label: "GIS Corridor Map", icon: MapPinned },
  { id: "economics", label: "Unit Economics Lab", icon: CircleDollarSign },
  { id: "profile", label: "Company profile", icon: Building2 },
];

const MONEY = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const DECIMAL = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const LIMITS = [
  ["ph", "pH level", "6.5–8.5 pH", (v) => v >= 6.5 && v <= 8.5],
  ["tss", "Total suspended solids (TSS)", "≤ 30 mg/L", (v) => v <= 30],
  ["bod", "Biochemical oxygen demand (BOD₅)", "≤ 30 mg/L", (v) => v <= 30],
  ["ec", "Electrical conductivity", "≤ 2,500 µS/cm", (v) => v <= 2500],
  ["fc", "Fecal coliforms", "≤ 200 CFU/100mL", (v) => v <= 200],
];
const SECTIONS = {
  overview: ["01 / Overview", "Executive Overview", "Corridor health, certified supply, and dispatch performance."],
  matcher: ["02 / Matching", "Smart Supply Matcher", "Allocate compliant water by end-use compatibility and delivered price."],
  quality: ["03 / Water quality", "Digital Quality Passports", "Laboratory results, NA 17603 thresholds, and dispatch safety."],
  demand: ["Command center", "Demand water", "Post an industrial or municipal demand into the matcher queue."],
  map: ["04 / GIS corridor map", "GIS Corridor Map", "Explore treatment plants and off-takers with geodesic distance calculations."],
  economics: ["05 / Economics", "Unit Economics Lab", "Compare delivered reclaimed-water pricing with the freshwater tariff."],
  profile: ["Command center", "Company profile", "Registration details for passports, contracts, and dispatch orders."],
};

function fmt(value) {
  return MONEY.format(Math.round(Number(value) || 0));
}

function shortDate(value) {
  return new Date(value).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
}

function App() {
  const [page, setPage] = useState("welcome");
  const [dashboard, setDashboard] = useState(null);
  const [config, setConfig] = useState(null);
  const [facilities, setFacilities] = useState([]);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);

  const refresh = useCallback(async () => {
    setError("");
    try {
      const [summary, settings, locations, company] = await Promise.all([
        getCached("/dashboard"),
        getCached("/config"),
        getCached("/facilities"),
        getCached("/profile"),
      ]);
      setDashboard(summary);
      setConfig(settings);
      setFacilities(locations);
      setProfile(company);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const notify = useCallback((message) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2800);
  }, []);

  const mutate = useCallback(async (action, success) => {
    setError("");
    try {
      const result = await action();
      await refresh();
      notify(success);
      return result;
    } catch (e) {
      setError(errorMessage(e));
      throw e;
    }
  }, [notify, refresh]);

  const current = SECTIONS[page];

  if (page === "welcome") {
    return <Welcome onJoin={() => setPage("profile")} />;
  }

  if (loading) {
    return <div className="loading-screen"><LoaderCircle className="spin" /> Connecting to AquaMatch API…</div>;
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setPage("overview"); }}>
          <span className="brand-mark"><Droplets size={25} /></span>
          <span><strong>AquaMatch <i>DZ</i></strong><small>Water reuse platform</small></span>
        </a>
        <div className="side-label">Workspace</div>
        <nav aria-label="Main navigation">
          {NAV.map(({ id, label, icon: Icon }) => (
            <button key={id} className={`nav-link ${page === id ? "active" : ""}`} onClick={() => { setPage(id); setMenuOpen(false); }}>
              <Icon size={18} /><span>{label}</span>
              {id === "quality" && dashboard?.batches?.some((batch) => batch.status === "hold") && <em>{dashboard.batches.filter((b) => b.status === "hold").length} hold</em>}
            </button>
          ))}
        </nav>
        <div className="side-status">
          <div className="status-title"><span className={`live-dot ${dashboard ? "" : "offline"}`} /> API and SQLite {dashboard ? "connected" : "disconnected"}</div>
          <span>Local data store</span>
          <strong>{fmt(dashboard?.certified_supply_m3)} m³</strong>
          <small>certified supply</small>
        </div>
      </aside>
      {menuOpen && <button className="scrim" aria-label="Close menu" onClick={() => setMenuOpen(false)} />}
      <main className="main-panel">
        <header className="topbar">
          <button className="icon-btn mobile-menu" aria-label="Open menu" onClick={() => setMenuOpen(true)}><Menu size={19} /></button>
          <div className="corridor-select"><MapPinned size={17} /><select aria-label="Corridor"><option>Algiers East · Rouïba–Réghaïa</option><option>Algiers South · Baraki–Oued Smar</option><option>Oran · Es-Sénia–El Karma</option></select><ChevronDown size={14} /></div>
          <div className="top-spacer" />
          <span className="api-indicator"><i /> Live data</span>
          <button className="icon-btn" title="Refresh data" aria-label="Refresh data" onClick={refresh}><RefreshCw size={17} /></button>
        </header>
        <div className="page-content">
          {error && <div className="alert error" role="alert"><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError("")}><X size={16} /></button></div>}
          <PageHeading details={current} action={page === "quality" ? <button className="btn primary" onClick={() => document.getElementById("register-form")?.scrollIntoView({ behavior: "smooth" })}><Plus size={17} /> Register lab batch</button> : null} />
          {!dashboard || !config ? <div className="empty-state">API data is unavailable. Check that the FastAPI service is running, then retry.</div> : (
            <>
              {page === "overview" && <Overview dashboard={dashboard} config={config} onNavigate={setPage} />}
              {page === "quality" && <Quality batches={dashboard.batches} config={config} onMutate={mutate} notify={notify} />}
              {page === "matcher" && <Matcher demands={dashboard.demands} batches={dashboard.batches} onMutate={mutate} />}
              {page === "demand" && <Demand config={config} demands={dashboard.demands} profile={profile} onMutate={mutate} />}
              {page === "map" && <FacilityMap facilities={facilities} />}
              {page === "economics" && <Economics config={config} />}
              {page === "profile" && profile && <Profile profile={profile} onSave={(data) => mutate(() => put("/profile", data), "Company profile saved")} />}
            </>
          )}
        </div>
      </main>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function Welcome({ onJoin }) {
  return (
    <main className="welcome-screen">
      <div className="water-caustics" aria-hidden="true" />
      <WaterAnimation />
      <section className="welcome-content" aria-labelledby="welcome-title">
        <svg className="welcome-logo" viewBox="0 0 180 190" role="img" aria-label="AquaMatch water drop logo">
          <path d="M90 5C77 30 25 83 25 119a65 65 0 1 0 130 0C155 83 103 30 90 5Z" fill="white" />
          <path d="M113 61c24 20 34 40 33 60a56 56 0 0 1-101 33c22 9 44 8 61-5 17-13 25-35 22-54-2-14-10-25-22-34" fill="none" stroke="#168b97" strokeWidth="9" strokeLinecap="round" />
          <path d="M103 77c14 11 19 24 16 38-4 18-21 31-40 30-10 0-19-4-27-12 17 2 32-6 39-19 7-12 6-26-1-37" fill="none" stroke="#168b97" strokeWidth="7" strokeLinecap="round" />
          <path d="M72 106c-10 13-11 27-4 39" fill="none" stroke="#168b97" strokeWidth="6" strokeLinecap="round" />
        </svg>
        <h1 id="welcome-title">Welcome to Aqua Match</h1>
        <p>AQUA DZ is an intelligent water management and sustainability platform designed to transform how Algeria monitors, manages, and protects its water resources.</p>
        <button className="welcome-join" type="button" onClick={onJoin}>Join</button>
      </section>
    </main>
  );
}

function WaterAnimation() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext("webgl", { alpha: true, antialias: false });
    if (!gl) return undefined;

    const vertexSource = `
      attribute vec2 position;
      void main() {
        gl_Position = vec4(position, 0.0, 1.0);
      }
    `;
    const fragmentSource = `
      precision mediump float;
      uniform vec2 resolution;
      uniform float time;

      vec2 hash2(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453);
      }

      float edgeDistance(vec2 p, float t) {
        vec2 cell = floor(p);
        vec2 local = fract(p);
        float nearest = 8.0;
        float second = 8.0;
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            vec2 offset = vec2(float(x), float(y));
            vec2 point = hash2(cell + offset);
            point = 0.5 + 0.5 * sin(t + 6.2831 * point);
            vec2 delta = offset + point - local;
            float distanceSquared = dot(delta, delta);
            if (distanceSquared < nearest) {
              second = nearest;
              nearest = distanceSquared;
            } else if (distanceSquared < second) {
              second = distanceSquared;
            }
          }
        }
        return sqrt(second) - sqrt(nearest);
      }

      void main() {
        vec2 uv = gl_FragCoord.xy / resolution;
        float aspect = resolution.x / resolution.y;
        vec2 point = vec2(uv.x * aspect, uv.y);
        float t = time * 0.35;
        vec2 wave = vec2(sin(point.y * 3.0 + t), cos(point.x * 3.0 + t * 1.2)) * 0.04;
        float edge = edgeDistance((point + wave) * 3.0, t);
        float fineEdge = edgeDistance((point - wave) * 5.5 + 3.7, t * 1.3);
        float caustic = 1.0 - smoothstep(0.0, 0.05, edge);
        float fineCaustic = (1.0 - smoothstep(0.0, 0.04, fineEdge)) * 0.5;
        float glow = (1.0 - smoothstep(0.0, 0.22, edge)) * 0.07;
        float alpha = clamp(caustic * 0.32 + fineCaustic * 0.18 + glow * 0.7, 0.0, 0.34);
        gl_FragColor = vec4(vec3(0.82, 0.98, 1.0), alpha);
      }
    `;

    function compileShader(type, source) {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.error("Water animation shader failed to compile:", gl.getShaderInfoLog(shader));
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    }

    const vertexShader = compileShader(gl.VERTEX_SHADER, vertexSource);
    const fragmentShader = compileShader(gl.FRAGMENT_SHADER, fragmentSource);
    if (!vertexShader || !fragmentShader) return undefined;

    const program = gl.createProgram();
    if (!program) return undefined;
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error("Water animation program failed to link:", gl.getProgramInfoLog(program));
      return undefined;
    }

    const buffer = gl.createBuffer();
    const position = gl.getAttribLocation(program, "position");
    const resolution = gl.getUniformLocation(program, "resolution");
    const time = gl.getUniformLocation(program, "time");
    if (!buffer || position < 0 || !resolution || !time) return undefined;

    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let startTime = 0;

    function render(timestamp) {
      const width = Math.max(1, Math.round(canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 1.5)));
      const height = Math.max(1, Math.round(canvas.clientHeight * Math.min(window.devicePixelRatio || 1, 1.5)));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(resolution, width, height);
      gl.uniform1f(time, reducedMotion ? 9 : (timestamp - startTime) / 1000 + 9);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!reducedMotion && document.visibilityState === "visible") {
        frame = window.requestAnimationFrame(render);
      }
    }

    function setVisibility() {
      if (document.visibilityState === "visible" && !reducedMotion && !frame) {
        startTime = performance.now();
        frame = window.requestAnimationFrame(render);
      } else if (document.visibilityState !== "visible" && frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
    }

    function resize() {
      if (!reducedMotion && !frame && document.visibilityState === "visible") {
        startTime = performance.now();
        frame = window.requestAnimationFrame(render);
      } else if (reducedMotion) {
        render(performance.now());
      }
    }

    document.addEventListener("visibilitychange", setVisibility);
    window.addEventListener("resize", resize);
    startTime = performance.now();
    if (reducedMotion) render(startTime);
    else frame = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", setVisibility);
      window.removeEventListener("resize", resize);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vertexShader);
      gl.deleteShader(fragmentShader);
    };
  }, []);

  return <canvas ref={canvasRef} className="water-animation" aria-hidden="true" />;
}

function PageHeading({ details, action }) {
  return <div className="page-heading"><div><p className="eyebrow">{details[0]}</p><h1>{details[1]}</h1><p className="page-subtitle">{details[2]}</p></div>{action}</div>;
}

function Kpi({ label, value, unit, note, icon: Icon }) {
  return <article className="card kpi"><div className="kpi-top"><span className="label">{label}</span><span className="kpi-icon"><Icon size={17} /></span></div><div className="kpi-value">{value}<small>{unit}</small></div><p>{note}</p></article>;
}

function Overview({ dashboard, config, onNavigate }) {
  const [range, setRange] = useState(14);
  const bars = useMemo(() => Array.from({ length: range }, (_, i) => 11_000 + Math.round(3300 * Math.sin((i + 30 - range) / 3.1) + ((i * 137) % 9) * 330 + i * 85)), [range]);
  const max = Math.max(...bars, 1);
  const plants = Object.values(config.sources).map((source) => [
    source.name,
    Math.round((source.base_price + 15 * config.rate_per_km_dzd) * config.price_markup),
  ]);
  const compliance = dashboard.quality_compliance_pct;
  return <>
    <div className="kpi-grid">
      <Kpi label="Certified supply" value={fmt(dashboard.certified_supply_m3)} unit="m³" note={`${dashboard.approved_batches} of ${dashboard.total_batches} batches approved`} icon={Droplets} />
      <Kpi label="Dispatched" value={fmt(dashboard.dispatched_m3)} unit="m³" note={`${dashboard.allocation_count} confirmed allocations`} icon={ArrowLeftRight} />
      <Kpi label="Avg delivered price" value={fmt(dashboard.average_delivered_price_dzd)} unit="DZD/m³" note={`Freshwater benchmark ${fmt(dashboard.freshwater_tariff_dzd)} DZD/m³`} icon={CircleDollarSign} />
      <Kpi label="Quality compliance" value={compliance} unit="%" note={`${dashboard.total_batches - dashboard.approved_batches} batch(es) on hold or expired`} icon={ShieldCheck} />
    </div>
    <div className="content-grid">
      <section className="card">
        <div className="card-heading"><div><h2>Water dispatched per day</h2><p className="muted">Volume trend · cubic metres</p></div><div className="segmented">{[7, 14, 30].map((n) => <button key={n} className={range === n ? "selected" : ""} onClick={() => setRange(n)}>{n} d</button>)}</div></div>
        <div className="chart-area"><div className="chart-ylabels"><span>20k</span><span>15k</span><span>10k</span><span>5k</span><span>0</span></div><div className="bar-chart">{bars.map((value, i) => <div className="bar-column" key={i}><span className="bar-tooltip">{fmt(value)} m³</span><i style={{ height: `${Math.min(value / 20_000 * 100, 100)}%` }} /></div>)}</div></div>
        <div className="chart-caption"><span>Last {range} days</span><span>Daily dispatched volume</span></div>
      </section>
      <section className="card"><div className="card-heading"><div><h2>Delivered price at 15 km</h2><p className="muted">Compared with freshwater tariff</p></div></div>
        <div className="price-list">{plants.map(([name, price]) => <div className="price-row" key={name}><span>{name}</span><div className="price-track"><i style={{ width: `${price / 160 * 100}%` }} /><b style={{ left: `${145 / 160 * 100}%` }} /></div><strong>{price}</strong></div>)}</div>
        <div className="benchmark"><i /> Freshwater benchmark · {dashboard.freshwater_tariff_dzd} DZD/m³</div>
      </section>
    </div>
    <section className="card table-card"><div className="card-heading"><div><h2>Recent certified batches</h2><p className="muted">Quality status and available volume</p></div><button className="text-button" onClick={() => onNavigate("quality")}>View passports →</button></div><BatchTable batches={dashboard.batches.slice(0, 4)} /></section>
  </>;
}

function StatusPill({ status }) {
  const labels = { approved: "Approved", hold: "Off-spec hold", expired: "Expired", matched: "Matched", partial: "Partial", open: "Open" };
  return <span className={`pill ${status === "approved" || status === "matched" ? "good" : status === "hold" ? "danger" : status === "partial" ? "warning" : "neutral"}`}>{labels[status] || status}</span>;
}

function BatchTable({ batches, onSelect }) {
  if (!batches.length) return <div className="empty-state">No water batches registered yet.</div>;
  return <div className="table-scroll"><table><thead><tr><th>Batch</th><th>Treatment plant</th><th>Volume</th><th>Laboratory</th><th>Quality status</th></tr></thead><tbody>{batches.map((batch) => <tr key={batch.id} onClick={() => onSelect?.(batch)} className={onSelect ? "clickable-row" : ""}><td><strong>{batch.id}</strong><small>{shortDate(batch.created_at)}</small></td><td>{batch.source}</td><td>{fmt(batch.volume_m3)} m³</td><td>{batch.laboratory}</td><td><StatusPill status={batch.status} /></td></tr>)}</tbody></table></div>;
}

function Quality({ batches, config, onMutate, notify }) {
  const [selectedId, setSelectedId] = useState(batches[0]?.id || "");
  const [filter, setFilter] = useState("all");
  const [verification, setVerification] = useState("");
  const [saving, setSaving] = useState(false);
  const selected = batches.find((batch) => batch.id === selectedId) || batches[0];
  const filtered = batches.filter((batch) => filter === "all" || (filter === "approved" ? batch.status === "approved" : batch.status !== "approved"));

  async function submit(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const parameters = Object.fromEntries(LIMITS.map(([key]) => [key, Number(form.get(key))]));
    setSaving(true);
    try {
      const created = await onMutate(() => post("/batches", {
        code: form.get("code"), volume_m3: Number(form.get("volume_m3")),
        laboratory: form.get("laboratory"), parameters,
      }), "Batch registered; passport status calculated");
      setSelectedId(created.id);
      formElement.reset();
    } catch { /* The API error is displayed by the application shell. */ }
    finally { setSaving(false); }
  }

  async function verify() {
    try {
      const result = await post(`/batches/${selected.id}/verify`, {});
      setVerification(result.valid ? "Certificate hash matches the ledger." : "Certificate hash mismatch.");
    } catch (e) { setVerification(errorMessage(e)); }
  }

  async function copyPassport() {
    await navigator.clipboard.writeText(JSON.stringify(selected, null, 2));
    notify("Passport JSON copied");
  }

  if (!selected) return <div className="card empty-state">No quality records found.</div>;
  const issues = LIMITS.filter(([key, , , check]) => !check(selected.parameters[key]));
  return <>
    <div className="quality-layout">
      <article className={`passport ${selected.status !== "approved" ? "on-hold" : ""}`}>
        <div className="passport-head"><div className="passport-head-row"><span>NA 17603 · Digital batch certificate</span><StatusPill status={selected.status} /></div><h2>{selected.id}</h2><p>{selected.source} · {selected.treatment}</p></div>
        <div className="passport-body">
          <div className="metadata"><div><span className="label">Accredited laboratory</span><strong>{selected.laboratory}</strong></div><div><span className="label">Valid until</span><strong>{shortDate(selected.valid_to)} UTC</strong></div></div>
          <div className="hash-block"><span className="label">SHA-256 certificate hash</span><code>{selected.certificate_hash}</code><div className="inline-actions"><button className="btn outline small" onClick={verify}><ClipboardCheck size={15} /> Verify hash</button><button className="btn outline small" onClick={copyPassport}>Copy passport JSON</button><span className="verification">{verification}</span></div></div>
          {issues.length > 0 && <div className="alert warning"><strong>Dispatch blocked.</strong> {issues.map((item) => item[1]).join(", ")} are outside NA 17603 limits.</div>}
          <h3>NA 17603 parameter thresholds</h3>
          <div className="parameter-list">{LIMITS.map(([key, label, threshold, check]) => {
            const value = Number(selected.parameters[key]);
            const okay = check(value);
            const scale = key === "ph" ? ((value - 6.5) / 2) * 100 : (value / (key === "ec" ? 3000 : key === "fc" ? 240 : 36)) * 100;
            return <div className={`parameter ${okay ? "" : "bad"}`} key={key}><div><strong>{label}</strong><b>{DECIMAL.format(value)} <small>{key === "ph" ? "pH" : key === "fc" ? "CFU/100mL" : key === "ec" ? "µS/cm" : "mg/L"}</small></b></div><div className="parameter-track"><i style={{ width: `${Math.max(3, Math.min(100, scale))}%` }} /></div><div className="parameter-foot"><span>{okay ? "Within limit" : "Exceeds limit"}</span><span>{threshold}</span></div></div>;
          })}</div>
          <h3>Approved end uses</h3><div className="chip-list">{selected.approved_uses.length ? selected.approved_uses.map((use) => <span className="chip" key={use}>{use}</span>) : <span className="muted">No approved uses while this batch is held or expired.</span>}</div>
        </div>
      </article>
      <aside className="card registry"><div className="card-heading"><h2>Batch registry</h2><span className="pill neutral">{batches.length} batches</span></div><div className="filter-chips">{[["all", "All"], ["approved", "Approved"], ["hold", "On hold / expired"]].map(([value, label]) => <button key={value} className={filter === value ? "active" : ""} onClick={() => setFilter(value)}>{label}</button>)}</div><div className="batch-cards">{filtered.map((batch) => <button className={`batch-card ${selected.id === batch.id ? "selected" : ""}`} key={batch.id} onClick={() => { setSelectedId(batch.id); setVerification(""); }}><div><strong>{batch.id}</strong><StatusPill status={batch.status} /></div><span>{batch.source}</span><small>{fmt(batch.volume_m3)} m³ · {shortDate(batch.created_at)}</small></button>)}</div></aside>
    </div>
    <section className="card register-card" id="register-form"><div className="card-heading"><div><h2>Register laboratory results</h2><p className="muted">Batch approval is determined automatically against NA 17603.</p></div></div><form className="form-grid" onSubmit={submit}>
      <label>Treatment plant<select name="code">{Object.entries(config.sources).map(([code, source]) => <option value={code} key={code}>{source.name}</option>)}</select></label>
      <label>Batch volume (m³)<input type="number" name="volume_m3" min="100" max="50000" step="100" defaultValue="4000" required /></label>
      <label className="span-two">Accredited laboratory<input name="laboratory" maxLength="80" defaultValue="Lab-RGH-04" required /></label>
      {LIMITS.map(([key, label]) => <label key={key}>{label}<input type="number" name={key} min="0" step={key === "fc" ? "1" : "0.1"} defaultValue={{ ph: 7.5, tss: 12, bod: 15, ec: 1500, fc: 80 }[key]} required /></label>)}
      <div className="span-two"><button className="btn primary" disabled={saving}>{saving ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />} Certify batch</button></div>
    </form></section>
  </>;
}

function Matcher({ demands, batches, onMutate }) {
  const [match, setMatch] = useState(null);
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  async function run() {
    setRunning(true);
    try { setMatch(await post("/matcher", {})); }
    catch { /* Error is displayed by the application shell. */ }
    finally { setRunning(false); }
  }
  async function confirm() {
    setConfirming(true);
    try {
      await onMutate(() => post("/matcher/confirm", { allocations: match.allocations }), "Dispatch allocations confirmed");
      setMatch(null);
    } catch { /* Error is displayed by the application shell. */ }
    finally { setConfirming(false); }
  }
  return <>
    <div className="page-action-row"><span className="muted">Prioritizes compatible certified supply by delivered price, then records dispatch in SQLite.</span><button className="btn primary" disabled={running} onClick={run}>{running ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />} Run matching</button></div>
    <div className="content-grid matcher-grid"><section className="card"><div className="card-heading"><div><h2>Demand queue</h2><p className="muted">{demands.length} active requirements</p></div></div><div className="table-scroll"><table><thead><tr><th>Buyer</th><th>End use</th><th>Open m³</th><th>Delivery node</th><th>Status</th></tr></thead><tbody>{demands.map((demand) => <tr key={demand.id}><td><strong>{demand.buyer}</strong><small>{demand.id}</small></td><td>{demand.end_use}</td><td>{fmt(demand.open_m3)}</td><td>{demand.node}</td><td><StatusPill status={demand.status} /></td></tr>)}</tbody></table></div></section>
      <section className="card"><div className="card-heading"><div><h2>Certified supply pool</h2><p className="muted">Off-spec and expired batches are excluded.</p></div></div><div className="supply-pool">{batches.map((batch) => <div className="supply-row" key={batch.id}><div><strong>{batch.id}</strong><span>{batch.source}</span></div><b className={batch.status === "approved" ? "good-text" : "danger-text"}>{batch.status === "approved" ? `${fmt(batch.volume_m3)} m³` : batch.status}</b></div>)}</div></section></div>
    {match && <section className="card allocation-card"><div className="card-heading"><div><h2>Proposed allocations</h2><p className="muted">Review the preview before committing dispatch.</p></div><div className="inline-actions"><button className="btn outline small" onClick={() => setMatch(null)}>Discard</button><button className="btn primary small" disabled={!match.allocations.length || confirming} onClick={confirm}>{confirming ? "Confirming…" : <><Check size={15} /> Confirm dispatch</>}</button></div></div>
      <div className="summary-boxes"><div><span className="label">Matched volume</span><strong>{fmt(match.matched_m3)} m³</strong></div><div><span className="label">Weighted price</span><strong>{DECIMAL.format(match.weighted_price_dzd)} DZD/m³</strong></div><div><span className="label">Buyer savings</span><strong>{fmt(match.buyer_saving_dzd)} DZD</strong></div><div><span className="label">Unmet demand</span><strong>{fmt(match.unmet.reduce((total, item) => total + item.volume_m3, 0))} m³</strong></div></div>
      {match.allocations.length ? <div className="table-scroll"><table><thead><tr><th>Buyer</th><th>Source batch</th><th>Volume</th><th>Distance</th><th>Price</th></tr></thead><tbody>{match.allocations.map((allocation, i) => <tr key={`${allocation.demand_id}-${allocation.batch_id}-${i}`}><td>{allocation.buyer}</td><td>{allocation.batch_id}</td><td>{fmt(allocation.volume_m3)} m³</td><td>{allocation.distance_km} km</td><td>{DECIMAL.format(allocation.price_dzd)} DZD/m³</td></tr>)}</tbody></table></div> : <div className="empty-state">No compatible certified supply for the open demand.</div>}
      {!!match.unmet.length && <p className="muted unmet-note">Still unmet: {match.unmet.map((item) => `${item.buyer} (${fmt(item.volume_m3)} m³)`).join(" · ")}</p>}
    </section>}
  </>;
}

function Demand({ config, demands, profile, onMutate }) {
  const [saving, setSaving] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const values = Object.fromEntries(new FormData(formElement));
    setSaving(true);
    try {
      await onMutate(() => post("/demands", { ...values, volume_m3: Number(values.volume_m3) }), "Demand posted to the matching queue");
      formElement.reset();
    } catch { /* Error is displayed by the application shell. */ }
    finally { setSaving(false); }
  }
  return <div className="content-grid"><section className="card"><div className="card-heading"><div><h2>Post water demand</h2><p className="muted">Add a buyer requirement to the shared matching queue.</p></div></div><form className="form-grid" onSubmit={submit}>
    <label className="span-two">Company or authority<input name="buyer" defaultValue={profile?.name || ""} maxLength="60" required /></label>
    <label>End use<select name="end_use">{config.end_uses.map((use) => <option key={use}>{use}</option>)}</select></label>
    <label>Volume (m³)<input name="volume_m3" type="number" min="100" step="100" defaultValue="2500" required /></label>
    <label>Delivery node<select name="node">{Object.entries(config.nodes).map(([id, node]) => <option value={id} key={id}>{node.name}</option>)}</select></label>
    <label>Needed by<select name="needed_by"><option>Within 24 h</option><option>Within 48 h</option><option>This week</option></select></label>
    <div className="span-two"><button className="btn primary" disabled={saving}>{saving ? "Posting…" : <><Plus size={16} /> Post demand</>}</button></div>
  </form></section>
  <section className="card"><div className="card-heading"><div><h2>Your demand activity</h2><p className="muted">Demand status updates after a confirmed allocation.</p></div></div><div className="activity-list">{demands.filter((d) => d.buyer === profile?.name).map((d) => <div className="activity-item" key={d.id}><span className="activity-icon"><Factory size={17} /></span><div><strong>{d.buyer}</strong><span>{fmt(d.volume_m3)} m³ · {d.end_use} · {d.node}</span></div><StatusPill status={d.status} /></div>)}</div></section></div>;
}

function MapController({ center, zoom }) {
  const map = useMap();
  useEffect(() => { map.flyTo(center, zoom, { duration: 0.8 }); }, [center, map, zoom]);
  return null;
}

const markerIcon = (role, selected) => L.divIcon({
  className: "",
  html: `<span class="map-marker ${role} ${selected ? "selected" : ""}"></span>`,
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

function FacilityMap({ facilities }) {
  const [selectedId, setSelectedId] = useState(facilities[0]?.id);
  const selected = facilities.find((item) => item.id === selectedId) || facilities[0];
  if (!selected) return <div className="card empty-state">Facility data is unavailable.</div>;
  const counterparts = facilities.filter((item) => item.id !== selected.id).map((item) => ({ ...item, distance: haversine(selected, item) })).sort((a, b) => a.distance - b.distance).slice(0, 5);
  const center = [selected.lat, selected.lng];
  return <div className="map-layout"><section className="card map-card"><div className="card-heading"><div><h2>Algeria facility network</h2><p className="muted">Select a marker to calculate distances to nearby partners.</p></div><span className="pill good">Geodesic distance</span></div>
      <div className="map-legend"><span><i className="step-key" /> Treatment plant</span><span><i className="buyer-key" /> Industrial buyer</span></div>
      <MapContainer center={center} zoom={8} scrollWheelZoom className="leaflet-map">
        <MapController center={center} zoom={selected.zone === "Algiers East" ? 11 : selected.zone === "Algiers South" ? 10 : 9} />
        <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        {counterparts.slice(0, 4).map((facility) => <Polyline key={`line-${facility.id}`} positions={[center, [facility.lat, facility.lng]]} pathOptions={{ color: "#0f7c85", dashArray: "6 7", weight: 2 }} />)}
        {facilities.map((facility) => <Marker key={facility.id} position={[facility.lat, facility.lng]} icon={markerIcon(facility.role, facility.id === selected.id)} eventHandlers={{ click: () => setSelectedId(facility.id) }}><Tooltip>{facility.name}</Tooltip></Marker>)}
      </MapContainer>
    </section><aside className="card map-inspector"><span className="label">Selected facility</span><h2>{selected.name}</h2><p className="muted">{selected.zone} · {selected.role === "step" ? "Treatment plant" : "Off-taker"}</p><div className="facility-metric"><span>Daily flow</span><strong>{fmt(selected.volume)} m³/day</strong></div><div className="facility-metric"><span>Coordinates</span><strong>{selected.lat.toFixed(4)}, {selected.lng.toFixed(4)}</strong></div><h3>Nearest counterparts</h3>{counterparts.map((facility) => <button className="nearby-row" key={facility.id} onClick={() => setSelectedId(facility.id)}><span><strong>{facility.name}</strong><small>{facility.zone}</small></span><b>{facility.distance.toFixed(1)} km</b></button>)}</aside></div>;
}

function haversine(a, b) {
  const radians = (value) => value * Math.PI / 180;
  const lat = radians(b.lat - a.lat);
  const lng = radians(b.lng - a.lng);
  const value = Math.sin(lat / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(lng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

const ECONOMICS = [
  ["volume_m3", "Daily volume", 500, 20000, 100, "m³/day"],
  ["treatment_dzd", "Treatment cost", 10, 80, 1, "DZD/m³"],
  ["distance_km", "Conveyance distance", 1, 60, 1, "km"],
  ["rate_dzd_km", "Conveyance cost", 0.5, 6, 0.1, "DZD/m³/km"],
  ["fee_dzd", "Platform and lab fee", 1, 15, 0.5, "DZD/m³"],
  ["margin_pct", "Seller margin", 0, 40, 1, "%"],
  ["freshwater_dzd", "Freshwater tariff", 60, 300, 1, "DZD/m³"],
];
const DEFAULT_ECONOMICS = { volume_m3: 6800, treatment_dzd: 28, distance_km: 14, rate_dzd_km: 2.6, fee_dzd: 4, margin_pct: 12, freshwater_dzd: 145 };

function Economics({ config }) {
  const [values, setValues] = useState({ ...DEFAULT_ECONOMICS, freshwater_dzd: config.freshwater_tariff_dzd });
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const query = new URLSearchParams(values).toString();
        const response = await getCached(`/economics?${query}`);
        if (active) { setResult(response); setError(""); }
      } catch (e) { if (active) setError(errorMessage(e)); }
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [values]);
  return <div className="economics-layout"><section className="card scenario-card"><div className="card-heading"><div><h2>Scenario</h2><p className="muted">Adjust costs and delivery assumptions.</p></div></div>{ECONOMICS.map(([key, label, min, max, step, unit]) => <label className="range-field" key={key}><span><strong>{label}</strong><output>{DECIMAL.format(values[key])} {unit}</output></span><input type="range" min={min} max={max} step={step} value={values[key]} onChange={(event) => setValues((current) => ({ ...current, [key]: Number(event.target.value) }))} /></label>)}<button className="btn outline small" onClick={() => setValues({ ...DEFAULT_ECONOMICS, freshwater_dzd: config.freshwater_tariff_dzd })}>Reset defaults</button></section>
    <div>{error && <div className="alert error">{error}</div>}{result && <><div className="kpi-grid economics-kpis"><Kpi label="Delivered price" value={DECIMAL.format(result.delivered_price_dzd)} unit="DZD/m³" note={result.saving_dzd_m3 >= 0 ? "Below freshwater tariff" : "Above freshwater tariff"} icon={CircleDollarSign} /><Kpi label="Buyer saving" value={DECIMAL.format(result.saving_dzd_m3)} unit="DZD/m³" note={`${DECIMAL.format(result.saving_pct)}% vs freshwater`} icon={Activity} /><Kpi label="Annual buyer saving" value={DECIMAL.format(result.annual_saving_million_dzd)} unit="M DZD" note={`At ${fmt(values.volume_m3)} m³/day`} icon={Droplets} /><Kpi label="Seller margin income" value={DECIMAL.format(result.seller_margin_million_dzd)} unit="M DZD/yr" note={`Break-even ${DECIMAL.format(result.break_even_distance_km)} km`} icon={CircleDollarSign} /></div><section className="card"><div className="card-heading"><div><h2>Price build-up per m³</h2><p className="muted">AquaMatch delivered price compared with freshwater.</p></div></div><PriceStack result={result} freshwater={values.freshwater_dzd} /></section></>}</div></div>;
}

function PriceStack({ result, freshwater }) {
  const total = Math.max(result.delivered_price_dzd, freshwater, 1);
  const parts = [["Treatment", result.treatment_dzd, "#0d5560"], ["Conveyance", result.conveyance_dzd, "#2f8f98"], ["Platform fee", result.fee_dzd, "#8fc7c9"], ["Margin", result.margin_dzd, "#e0a43a"]];
  return <div className="price-stack-wrap"><div className="stack-label"><strong>AquaMatch delivered</strong><strong>{DECIMAL.format(result.delivered_price_dzd)} DZD</strong></div><div className="price-stack">{parts.map(([label, amount, color]) => <i key={label} title={`${label}: ${DECIMAL.format(amount)} DZD/m³`} style={{ width: `${amount / total * 100}%`, background: color }} />)}</div><div className="stack-label"><strong>Freshwater tariff</strong><strong>{fmt(freshwater)} DZD</strong></div><div className="price-stack freshwater"><i style={{ width: `${freshwater / total * 100}%` }} /></div><div className="stack-legend">{parts.map(([label, , color]) => <span key={label}><i style={{ background: color }} />{label}</span>)}</div></div>;
}

function Profile({ profile, onSave }) {
  const [saving, setSaving] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setSaving(true);
    try { await onSave(values); } catch { /* Error is displayed by the application shell. */ }
    finally { setSaving(false); }
  }
  return <div className="content-grid"><section className="card"><div className="card-heading"><div><h2>Company registration</h2><p className="muted">Your profile is stored in the local SQLite database.</p></div></div><form className="form-grid" onSubmit={submit}>
    <label className="span-two">Company name<input name="name" defaultValue={profile.name} required /></label>
    <label>Platform role<select name="role" defaultValue={profile.role}><option>Supplier</option><option>Buyer</option><option>Both</option></select></label>
    <label>Wilaya<input name="wilaya" defaultValue={profile.wilaya} /></label>
    <label>NIF<input name="nif" defaultValue={profile.nif} /></label>
    <label>Commercial register (RC)<input name="rc" defaultValue={profile.rc} /></label>
    <label>Email<input name="email" type="email" defaultValue={profile.email} /></label>
    <label>Phone<input name="phone" defaultValue={profile.phone} /></label>
    <div className="span-two"><button className="btn primary" disabled={saving}>{saving ? "Saving…" : <><Check size={16} /> Save profile</>}</button></div>
  </form></section><section className="card verification-card"><div className="card-heading"><div><h2>Verification</h2><p className="muted">Platform connectivity and operating status.</p></div></div><div className="verification-row"><span className="check-mark"><Check size={15} /></span><div><strong>ALGERAC accreditation</strong><small>ISO/IEC 17025 laboratories linked</small></div></div><div className="verification-row"><span className="check-mark"><Check size={15} /></span><div><strong>ONA / SEAAL link</strong><small>Telemetry feed active</small></div></div><div className="verification-row pending"><span className="check-mark">!</span><div><strong>Offtake agreement</strong><small>Signature pending for Rouïba zone</small></div></div><p className="muted">Sample organization details. Update them to your registration data.</p></section></div>;
}

export default App;
