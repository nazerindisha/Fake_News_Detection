from io import BytesIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import settings
from app.main import app
from app.services.classifier import ClassifierService
from app.services.container import get_image_detector, get_orchestrator
from app.services.database import VerificationDatabase
from app.services.retriever import RetrieverService
from app.services.scraper import ScraperService
from app.services.verifier import VerificationOrchestrator


def _make_test_jpeg_bytes(width: int = 96, height: int = 64) -> bytes:
    img = Image.new("RGB", (width, height), color=(28, 72, 130))
    # Draw contrasting patch so JPEG compression produces non-zero residuals
    for x in range(16, 48):
        for y in range(16, 48):
            img.putpixel((x, y), (230, 210, 45))
    buf = BytesIO()
    img.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


class TestVerificationApiEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls._orig_uploads_dir = settings.UPLOADS_DIR
        cls._orig_db_path = settings.DATABASE_PATH

        tmp_root = Path(cls._tmpdir.name)
        settings.UPLOADS_DIR = tmp_root / "uploads"
        settings.UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        settings.DATABASE_PATH = tmp_root / "verifact_test.db"

        cls.test_db = VerificationDatabase(settings.DATABASE_PATH)
        cls.test_classifier = ClassifierService()
        cls.test_retriever = RetrieverService()
        cls.test_image_detector = get_image_detector()
        cls.test_orchestrator = VerificationOrchestrator(
            classifier=cls.test_classifier,
            retriever=cls.test_retriever,
            image_detector=cls.test_image_detector,
            db=cls.test_db,
        )

        app.dependency_overrides[get_orchestrator] = lambda: cls.test_orchestrator
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        app.dependency_overrides.clear()
        settings.UPLOADS_DIR = cls._orig_uploads_dir
        settings.DATABASE_PATH = cls._orig_db_path
        cls._tmpdir.cleanup()

    def setUp(self):
        self.client.delete("/api/history")

    def test_health_and_about_endpoints(self):
        health_res = self.client.get("/api/v1/health")
        self.assertEqual(health_res.status_code, 200)
        health_data = health_res.json()
        self.assertIn("models_status", health_data)
        self.assertIn("image_model_loaded", health_data["models_status"])

        about_res = self.client.get("/api/system/about")
        self.assertEqual(about_res.status_code, 200)
        about_data = about_res.json()
        self.assertEqual(about_data["project_name"], settings.PROJECT_NAME)
        self.assertIn("models", about_data)
        self.assertIn("retrieval", about_data)
        self.assertIn("technologies", about_data)

    def test_verify_text_english_and_bangla_persists_history(self):
        with patch.object(self.test_retriever, "find_matches", return_value=[]):
            res_en = self.client.post(
                "/api/verify/text",
                json={"text": "Researchers measured seasonal solar radiation variations across the observatory network.", "language": "auto"},
            )
            self.assertEqual(res_en.status_code, 200)
            data_en = res_en.json()
            self.assertEqual(data_en["verification_type"], "text")
            self.assertEqual(data_en["language_code"], "en")
            self.assertIn(data_en["result"]["verdict"], {"UNVERIFIED", "INCONCLUSIVE", "SUPPORTED", "FALSE", "MISLEADING"})

            res_bn = self.client.post(
                "/api/verify/text",
                json={"text": "ঢাকা বিশ্ববিদ্যালয়ে নতুন বিজ্ঞান গবেষণাগার উদ্বোধন করা হয়েছে।", "language": "auto"},
            )
            self.assertEqual(res_bn.status_code, 200)
            data_bn = res_bn.json()
            self.assertEqual(data_bn["language_code"], "bn")
            self.assertEqual(data_bn["language"], "Bangla")

        hist_res = self.client.get("/api/history?type=text&page=1&page_size=10")
        self.assertEqual(hist_res.status_code, 200)
        hist_data = hist_res.json()
        self.assertEqual(hist_data["total"], 2)

    def test_verify_text_supported_via_corroborating_source(self):
        mock_matches = [
            {
                "source_type": "local_historical",
                "source_label": "Reuters Archive",
                "title": "NASA SOFIA confirms water molecules on sunlit lunar surface",
                "subject": "ScienceNews",
                "date": "2020-10-26",
                "similarity_score": 0.78,
                "snippet": "Water molecules confirmed by NASA stratospheric observatory.",
                "url": "https://www.nasa.gov/moon-water-test",
            }
        ]
        with patch.object(self.test_retriever, "find_matches", return_value=mock_matches):
            res = self.client.post(
                "/api/verify/text",
                json={"text": "NASA SOFIA observatory confirms water molecules on the sunlit surface of the Moon.", "language": "en"},
            )
        self.assertEqual(res.status_code, 200)
        payload = res.json()
        self.assertEqual(payload["evidence"]["supporting_sources"], 1)
        self.assertEqual(payload["evidence"]["sources"][0]["relationship"], "Supports Claim")

    def test_verify_url_ssrf_and_invalid_rejected(self):
        ssrf_res = self.client.post("/api/verify/url", json={"url": "http://127.0.0.1:8000/private", "language": "auto"})
        self.assertEqual(ssrf_res.status_code, 400)

        bad_scheme = self.client.post("/api/verify/url/preview", json={"url": "ftp://example.com/file", "language": "auto"})
        self.assertEqual(bad_scheme.status_code, 400)

    def test_verify_url_preview_and_analysis_success(self):
        fake_scrape = {
            "success": True,
            "content": "NASA scientists published peer-reviewed findings confirming trace lunar water deposits in sunlit craters.",
            "title": "Lunar Water Study Published",
            "author": "Science Desk",
            "date": "2024-11-10",
            "url": "https://example.org/science/lunar-water",
            "error": None,
        }
        with patch.object(ScraperService, "scrape_article", return_value=fake_scrape), patch.object(
            self.test_retriever, "find_matches", return_value=[]
        ):
            preview_res = self.client.post(
                "/api/verify/url/preview",
                json={"url": "https://example.org/science/lunar-water", "language": "auto"},
            )
            self.assertEqual(preview_res.status_code, 200)
            prev = preview_res.json()
            self.assertEqual(prev["title"], "Lunar Water Study Published")
            self.assertEqual(prev["domain"], "example.org")

            verify_res = self.client.post(
                "/api/verify/url",
                json={"url": "https://example.org/science/lunar-water", "language": "auto"},
            )
            self.assertEqual(verify_res.status_code, 200)
            ver_data = verify_res.json()
            self.assertEqual(ver_data["verification_type"], "url")
            self.assertIsNotNone(ver_data["url_details"])
            self.assertEqual(ver_data["url_details"]["domain"], "example.org")

    def test_verify_image_ela_artifacts_and_security(self):
        img_bytes = _make_test_jpeg_bytes()
        res = self.client.post(
            "/api/verify/image?quality=90",
            files={"file": ("sample_photo.jpg", img_bytes, "image/jpeg")},
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["verification_type"], "image")
        forensics = data["image_forensics"]
        self.assertEqual(forensics["dimensions"], "96 x 64 px")
        self.assertIn("ela_mean", forensics["ela_metrics"])
        self.assertTrue(len(forensics["detected_anomalies"]) >= 1)

        # Artifacts should be downloadable
        orig_res = self.client.get(forensics["original_image_url"])
        self.assertEqual(orig_res.status_code, 200)
        ela_res = self.client.get(forensics["ela_image_url"])
        self.assertEqual(ela_res.status_code, 200)
        self.assertEqual(ela_res.headers.get("content-type"), "image/png")

        # Path traversal & invalid extension checks
        trav = self.client.get("/api/uploads/.._secret.txt")
        self.assertIn(trav.status_code, (400, 404))

        bad_type = self.client.post(
            "/api/verify/image",
            files={"file": ("note.txt", b"hello", "text/plain")},
        )
        self.assertEqual(bad_type.status_code, 400)

        oversized = self.client.post(
            "/api/verify/image",
            files={"file": ("huge.jpg", b"A" * (5 * 1024 * 1024 + 10), "image/jpeg")},
        )
        self.assertEqual(oversized.status_code, 413)

        # Deleting the verification removes both DB row and uploaded artifact files
        vid = data["verification_id"]
        del_res = self.client.delete(f"/api/history/{vid}")
        self.assertEqual(del_res.status_code, 200)
        self.assertEqual(self.client.get(forensics["original_image_url"]).status_code, 404)
        self.assertEqual(self.client.get(forensics["ela_image_url"]).status_code, 404)

    def test_history_filtering_pagination_detail_and_clear(self):
        with patch.object(self.test_retriever, "find_matches", return_value=[]):
            created_ids = []
            for idx in range(3):
                r = self.client.post(
                    "/api/verify/text",
                    json={"text": f"Verification claim number {idx} regarding economic policy announcement.", "language": "en"},
                )
                self.assertEqual(r.status_code, 200)
                created_ids.append(r.json()["verification_id"])

        page1 = self.client.get("/api/history?type=text&page=1&page_size=2").json()
        self.assertEqual(page1["total"], 3)
        self.assertEqual(page1["total_pages"], 2)
        self.assertEqual(len(page1["items"]), 2)

        search_res = self.client.get("/api/history?q=number%202").json()
        self.assertEqual(search_res["total"], 1)

        detail_res = self.client.get(f"/api/history/{created_ids[0]}")
        self.assertEqual(detail_res.status_code, 200)
        self.assertIn("report", detail_res.json())

        clear_res = self.client.delete("/api/history")
        self.assertEqual(clear_res.status_code, 200)
        empty_hist = self.client.get("/api/history").json()
        self.assertEqual(empty_hist["total"], 0)


if __name__ == "__main__":
    unittest.main()
