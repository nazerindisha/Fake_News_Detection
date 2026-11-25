from pathlib import Path
import joblib
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, classification_report
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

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


def train_model(
    csv_path: str = "ela_dataset.csv",
    model_out: str = "image_forensics_model.joblib",
) -> None:
    df = pd.read_csv(csv_path)
    df = df.dropna(subset=FEATURE_COLS + ["label"]).copy()
    df["label"] = df["label"].astype(int)

    if len(df) < 10 or df["label"].nunique() < 2:
        raise ValueError(
            "Need labeled rows for both class 0 (authentic) and class 1 (ai_generated) in ela_dataset.csv."
        )

    X = df[FEATURE_COLS].astype(float)
    y = df["label"]

    test_size = 0.2 if len(df) >= 20 else 0.25
    stratify = y if y.value_counts().min() >= 2 else None

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=test_size, random_state=42, stratify=stratify
    )

    pipeline = Pipeline([
        ("scaler", StandardScaler()),
        ("clf", RandomForestClassifier(n_estimators=200, random_state=42, class_weight="balanced")),
    ])

    pipeline.fit(X_train, y_train)
    preds = pipeline.predict(X_test)

    print(f"Accuracy: {accuracy_score(y_test, preds):.4f}")
    print(classification_report(y_test, preds, target_names=["authentic", "ai_generated"], zero_division=0))

    out_path = Path(model_out)
    joblib.dump(pipeline, out_path)
    print(f"Saved trained model to '{out_path.resolve()}'.")


if __name__ == "__main__":
    train_model()