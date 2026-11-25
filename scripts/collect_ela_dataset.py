import csv
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter
from app.services.image_detector import ImageDetectorService


def compute_extra_features(image_bytes: bytes) -> dict:
    with Image.open(Path(image_bytes)) if isinstance(image_bytes, (str, Path)) else _open_bytes(image_bytes) as img:
        rgb = img.convert("RGB")
        hsv = rgb.convert("HSV")
        gray = rgb.convert("L")

        # High-frequency / edge detail proxy via Laplacian-like edge filter
        edges = gray.filter(ImageFilter.FIND_EDGES)
        edge_arr = np.asarray(edges, dtype=np.float32)

        hsv_arr = np.asarray(hsv, dtype=np.float32)
        sat_channel = hsv_arr[:, :, 1] / 255.0
        val_channel = hsv_arr[:, :, 2] / 255.0

        return {
            "edge_mean": round(float(np.mean(edge_arr)), 4),
            "edge_std": round(float(np.std(edge_arr)), 4),
            "sat_mean": round(float(np.mean(sat_channel)), 4),
            "sat_std": round(float(np.std(sat_channel)), 4),
            "val_std": round(float(np.std(val_channel)), 4),
        }


def _open_bytes(data: bytes):
    from io import BytesIO
    return Image.open(BytesIO(data))


def collect_dataset(samples_dir: str = "samples", output_csv: str = "ela_dataset.csv") -> None:
    detector = ImageDetectorService(quality=90)
    root = Path(samples_dir)

    if not root.exists():
        print(f"Folder '{samples_dir}' not found. Create it and add authentic/ai images.")
        return

    image_extensions = {".jpg", ".jpeg", ".png", ".webp", ".avif"}
    rows = []

    for img_path in sorted(root.rglob("*")):
        if not img_path.is_file() or img_path.suffix.lower() not in image_extensions:
            continue

        parent_name = img_path.parent.name.lower()
        stem_lower = img_path.stem.lower()

        if parent_name in {"ai", "ai_generated", "generated", "synthetic", "fake"} or any(
            tag in stem_lower for tag in ("_ai", "_generated", "_synthetic", "_fake")
        ):
            label = 1
            label_name = "ai_generated"
        elif parent_name in {"authentic", "real", "original", "non_ai"}:
            label = 0
            label_name = "authentic"
        else:
            label = ""
            label_name = "unlabeled"

        try:
            image_bytes = img_path.read_bytes()
            result = detector.predict(image_bytes=image_bytes, quality=90)
            features = result.get("features", {})
            extra = compute_extra_features(image_bytes)

            rows.append({
                "file_path": str(img_path),
                "filename": img_path.name,
                "format": features.get("format", ""),
                "width": features.get("width", ""),
                "height": features.get("height", ""),
                "quality": features.get("quality", 90),
                "ela_mean": features.get("ela_mean", ""),
                "ela_std": features.get("ela_std", ""),
                "ela_max": features.get("ela_max", ""),
                "high_error_ratio": features.get("high_error_ratio", ""),
                "edge_mean": extra["edge_mean"],
                "edge_std": extra["edge_std"],
                "sat_mean": extra["sat_mean"],
                "sat_std": extra["sat_std"],
                "val_std": extra["val_std"],
                "baseline_verdict": result.get("verdict", ""),
                "label": label,
                "label_name": label_name,
            })
            print(
                f"[OK] {img_path.name} ({label_name}) -> "
                f"ela_mean={features.get('ela_mean')}, edge_std={extra['edge_std']}, sat_mean={extra['sat_mean']}"
            )
        except Exception as exc:
            print(f"[SKIP] {img_path.name}: {exc}")

    output_path = Path(output_csv)
    fieldnames = [
        "file_path",
        "filename",
        "format",
        "width",
        "height",
        "quality",
        "ela_mean",
        "ela_std",
        "ela_max",
        "high_error_ratio",
        "edge_mean",
        "edge_std",
        "sat_mean",
        "sat_std",
        "val_std",
        "baseline_verdict",
        "label",
        "label_name",
    ]

    with output_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    print(f"\nSaved {len(rows)} rows to '{output_path.resolve()}'.")


if __name__ == "__main__":
    collect_dataset()