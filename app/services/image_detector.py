from io import BytesIO
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
from PIL import Image, ImageChops, ImageFilter

FEATURE_COLS = [
    "ela_mean",
    "ela_std",
    "ela_max",
    "high_error_ratio",
    "edge_mean",
    "edge_std",
    "sat_mean",
    "sat_std",
    "val_std",
]
HIGH_ERROR_THRESHOLD = 25.0


class ImageDetectorService:
    def __init__(self, quality: int = 90, model_path: str | None = None):
        self.quality = quality
        project_root = Path(__file__).resolve().parents[2]
        default_model = project_root / "image_forensics_model.joblib"
        self.model_path = Path(model_path) if model_path else default_model
        self.model = self._load_model()

    def _load_model(self):
        if self.model_path.exists():
            try:
                return joblib.load(self.model_path)
            except Exception as exc:
                print(
                    f"[ImageDetectorService] Warning: failed to load model "
                    f"'{self.model_path}' ({exc}). Falling back to heuristic baseline."
                )
        return None

    def compute_ela_features(self, image_bytes: bytes, quality: int | None = None) -> dict:
        target_quality = quality if quality is not None else self.quality

        try:
            with Image.open(BytesIO(image_bytes)) as img:
                original_format = img.format or "UNKNOWN"
                rgb_img = img.convert("RGB")
                width, height = rgb_img.size

                buffer = BytesIO()
                rgb_img.save(buffer, format="JPEG", quality=target_quality)
                buffer.seek(0)

                with Image.open(buffer) as recompressed_img:
                    diff_img = ImageChops.difference(rgb_img, recompressed_img.convert("RGB"))
                    diff_arr = np.asarray(diff_img, dtype=np.float32)

                gray_img = rgb_img.convert("L")
                edges_arr = np.asarray(gray_img.filter(ImageFilter.FIND_EDGES), dtype=np.float32)
                hsv_arr = np.asarray(rgb_img.convert("HSV"), dtype=np.float32)
        except Exception as exc:
            raise ValueError(f"Invalid or unreadable image bytes: {exc}") from exc

        pixel_error = diff_arr.mean(axis=2)
        sat_channel = hsv_arr[:, :, 1] / 255.0
        val_channel = hsv_arr[:, :, 2] / 255.0

        return {
            "format": original_format,
            "width": int(width),
            "height": int(height),
            "quality": int(target_quality),
            "ela_mean": round(float(np.mean(pixel_error)), 4),
            "ela_std": round(float(np.std(pixel_error)), 4),
            "ela_max": round(float(np.max(pixel_error)), 2),
            "high_error_ratio": round(float(np.mean(pixel_error >= HIGH_ERROR_THRESHOLD)), 5),
            "edge_mean": round(float(np.mean(edges_arr)), 4),
            "edge_std": round(float(np.std(edges_arr)), 4),
            "sat_mean": round(float(np.mean(sat_channel)), 4),
            "sat_std": round(float(np.std(sat_channel)), 4),
            "val_std": round(float(np.std(val_channel)), 4),
        }

    def _predict_with_heuristic(self, features: dict) -> dict:
        score = 0
        if features["ela_mean"] >= 2.0:
            score += 1
        if features["ela_std"] >= 5.0:
            score += 1
        if features["high_error_ratio"] >= 0.02:
            score += 1

        is_ai = score >= 2
        confidence = round(min(92.0, max(55.0, 55.0 + score * 12.0)), 2)

        return {
            "verdict": "LIKELY AI-GENERATED (BASELINE)" if is_ai else "LIKELY AUTHENTIC / NON-AI (BASELINE)",
            "mode": "heuristic_baseline",
            "confidence": confidence,
            "features": features,
            "note": "Baseline heuristic fallback; retrain image_forensics_model.joblib on labeled AI vs. authentic images for reliable results.",
        }

    def _predict_with_ml(self, features: dict) -> dict:
        row = pd.DataFrame([{col: float(features[col]) for col in FEATURE_COLS}])
        pred = int(self.model.predict(row)[0])

        confidence = 75.0
        if hasattr(self.model, "predict_proba"):
            probs = self.model.predict_proba(row)[0]
            confidence = round(float(np.max(probs)) * 100, 2)

        is_ai = pred == 1
        return {
            "verdict": "LIKELY AI-GENERATED" if is_ai else "LIKELY AUTHENTIC / NON-AI",
            "mode": "ml_classifier",
            "confidence": confidence,
            "features": features,
            "note": "Classified using trained ELA + image forensic feature pipeline.",
        }

    def predict(self, image_bytes: bytes, quality: int | None = None) -> dict:
        features = self.compute_ela_features(image_bytes=image_bytes, quality=quality)

        if self.model is not None:
            try:
                return self._predict_with_ml(features)
            except Exception as exc:
                print(
                    f"[ImageDetectorService] Warning: ML prediction failed ({exc}). "
                    "Using heuristic baseline."
                )

        return self._predict_with_heuristic(features)
