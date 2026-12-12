import tempfile
import unittest
from pathlib import Path

from app import main


class AquaMatchDomainTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        main.DB_PATH = Path(self.temp_dir.name) / "test.sqlite3"
        main.cache.invalidate("batches", "demands", "dashboard", "matcher", "profile")
        main.init_db()

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_batch_status_uses_quality_thresholds(self):
        batch = main.read_batches()[0]
        batch["parameters"]["tss"] = 30.1
        self.assertEqual(main.batch_status(batch), "hold")
        batch["parameters"]["tss"] = 30
        self.assertEqual(main.batch_status(batch), "approved")

    def test_matcher_only_allocates_approved_batches_for_allowed_use(self):
        result = main.make_match()
        batch_ids = {batch["id"] for batch in main.read_batches() if batch["status"] == "approved"}
        self.assertTrue(result["allocations"])
        self.assertTrue(all(item["batch_id"] in batch_ids for item in result["allocations"]))
        self.assertTrue(all(item["volume_m3"] > 0 for item in result["allocations"]))

    def test_seed_certificate_hash_matches_persisted_batch(self):
        batch = main.read_batches()[0]
        self.assertEqual(main.certificate_hash(batch), batch["certificate_hash"])


if __name__ == "__main__":
    unittest.main()
