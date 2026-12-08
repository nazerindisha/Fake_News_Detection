import mimetypes
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from app.core.config import settings
from app.services.classifier import ClassifierService, detect_language
from app.services.database import VerificationDatabase
from app.services.image_detector import ImageDetectorService
from app.services.retriever import RetrieverService
from app.services.scraper import ScraperService

SENSATIONAL_EN_TRIGGERS = (
    "breaking", "secretly", "exposed", "shocking",
    "they don't want you to know", "miracle", "conspiracy", "unbelievable"
)
SENSATIONAL_BN_TRIGGERS = (
    "ভাইরাল", "ফাঁস", "গোপন", "অবাক হবেন", "তোলপাড়",
    "গুজব", "ষড়যন্ত্র", "মাত্র ৩ দিনে", "চমকে যাবেন", "বিস্ময়কর"
)
DEBUNK_MARKERS = (
    "fake", "hoax", "false", "debunk", "fact check", "fact-check", "misleading", "rumor",
    "গুজব", "মিথ্যা", "ভুয়া", "ভুয়া", "ফ্যাক্টচেক", "ফ্যাক্ট চেক", "অপপ্রচার"
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _extract_publisher_name(match: Dict[str, Any]) -> str:
    source_type = match.get("source_type", "")
    url = match.get("url")
    if source_type == "local_historical":
        return str(match.get("source_label") or "Verified News Archive")
    if url:
        try:
            netloc = urlparse(url).netloc.lower()
            if netloc.startswith("www."):
                netloc = netloc[4:]
            return netloc or str(match.get("source_label") or "Web Reference")
        except Exception:
            pass
    return str(match.get("source_label") or "Web Reference")


def _classify_evidence_relationship(match: Dict[str, Any], claim_text: str) -> str:
    sim = float(match.get("similarity_score", 0.0) or 0.0)
    combined_source = f"{match.get('title', '')} {match.get('snippet', '')}".lower()
    claim_lower = claim_text.lower()

    # Check if external fact-check or news report explicitly labels a similar topic as debunked/rumor
    # while the claim itself does not already phrase itself as a debunk report.
    has_debunk = any(m in combined_source for m in DEBUNK_MARKERS) and not any(
        m in claim_lower for m in ("fact check", "fact-check", "debunk")
    )
    if has_debunk and sim >= 0.40:
        return "Contradicts Claim"

    if match.get("source_type") == "local_historical":
        if sim >= 0.42:
            return "Supports Claim"
        if sim >= 0.20:
            return "Related Information"
        return "Insufficient Evidence"

    if sim >= 0.65:
        return "Supports Claim"
    if sim >= 0.32:
        return "Related Information"
    return "Insufficient Evidence"


class VerificationOrchestrator:
    """
    Coordinates end-to-end Text, Article URL, and Image Forensics verification,
    structured evidence analysis, SQLite history persistence, and safe upload management.
    """

    def __init__(
        self,
        classifier: Optional[ClassifierService] = None,
        retriever: Optional[RetrieverService] = None,
        image_detector: Optional[ImageDetectorService] = None,
        db: Optional[VerificationDatabase] = None,
    ):
        self.classifier = classifier or ClassifierService()
        self.retriever = retriever or RetrieverService()
        self.image_detector = image_detector or ImageDetectorService(quality=90)
        self.db = db or VerificationDatabase(settings.DATABASE_PATH)
        settings.UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

    def _build_sources_and_overview(
        self, raw_matches: List[Dict[str, Any]], input_text: str
    ) -> Tuple[List[Dict[str, Any]], int, int, int]:
        analyzed_sources: List[Dict[str, Any]] = []
        supporting = 0
        contradicting = 0
        unverified = 0

        for m in raw_matches:
            sim = float(m.get("similarity_score", 0.0) or 0.0)
            relationship = _classify_evidence_relationship(m, input_text)

            if relationship == "Supports Claim":
                supporting += 1
            elif relationship == "Contradicts Claim":
                contradicting += 1
            else:
                unverified += 1

            analyzed_sources.append({
                "publisher": _extract_publisher_name(m),
                "title": str(m.get("title") or "Matched Record"),
                "url": m.get("url"),
                "date": str(m.get("date") or "Unknown"),
                "subject": str(m.get("subject") or "General"),
                "snippet": str(m.get("snippet") or ""),
                "similarity_score": round(sim, 4),
                "relevance": f"{round(sim * 100)}% Lexical Overlap" if sim > 0 else "Web Result",
                "relationship": relationship,
                "source_type": str(m.get("source_type") or "live_web_search"),
            })

        return analyzed_sources, supporting, contradicting, unverified

    def _synthesize_text_verdict(
        self,
        raw_prediction: str,
        raw_confidence_pct: float,
        model_loaded: bool,
        input_text: str,
        lang_code: str,
        supporting: int,
        contradicting: int,
        analyzed_sources: List[Dict[str, Any]],
        model_note: Optional[str],
    ) -> Tuple[str, str, Optional[float], Optional[float], str, str, str]:
        """
        Determines an honest 5-state verification verdict grounded in actual model outputs
        and retrieved sources without forcing every prediction into binary Real/Fake.
        """
        text_lower = input_text.lower()
        triggers = SENSATIONAL_BN_TRIGGERS if lang_code == "bn" else SENSATIONAL_EN_TRIGGERS
        has_sensational_cues = any(t in text_lower for t in triggers) or input_text.count("!") >= 2

        if not model_loaded or raw_prediction == "Unverified":
            if contradicting > 0 and supporting == 0:
                return (
                    "FALSE",
                    "unverified",
                    None,
                    None,
                    "Contradicted by Retrieved Sources",
                    "Retrieved fact-check/web references raise direct contradictions. Local ML classifier artifact is not loaded.",
                    f"Retrieved evidence contains debunking or contradicting reports ({contradicting} source(s)), while offline ML model weights are currently uninitialized ({model_note or 'models not trained'}).",
                )
            if supporting > 0 and contradicting == 0 and any(
                s["source_type"] == "local_historical" and s["similarity_score"] >= 0.50
                for s in analyzed_sources
            ):
                return (
                    "SUPPORTED",
                    "unverified",
                    None,
                    None,
                    "Verified by Archive Records",
                    "Substantiated by matching verified archive records. Offline ML classifier weights are not loaded.",
                    f"Matching authentic records were located in the verified corpus ({supporting} supporting record(s)); offline ML text weights are not loaded.",
                )
            if analyzed_sources:
                return (
                    "INCONCLUSIVE",
                    "unverified",
                    None,
                    None,
                    "Partial Web References Found",
                    "Related web or archive references were retrieved, but offline ML weights are not loaded for automated classification.",
                    f"Retrieved {len(analyzed_sources)} related reference(s), but the trained TF-IDF classifier weights for {('Bangla' if lang_code == 'bn' else 'English')} are not currently loaded on disk.",
                )
            return (
                "UNVERIFIED",
                "unverified",
                None,
                None,
                "Unable to Verify Automatically",
                "No ML classifier artifact is loaded and no corroborating external sources were retrieved.",
                model_note or "Neither local ML classifier weights nor matching ground-truth articles were available to verify this input.",
            )

        # Model artifact IS loaded cleanly
        predicted_class = "real" if raw_prediction == "Real" else "fake"
        conf_norm = round(raw_confidence_pct / 100.0, 4)
        conf_pct = round(raw_confidence_pct, 1)

        if predicted_class == "real":
            if contradicting > 0:
                return (
                    "MISLEADING",
                    predicted_class,
                    conf_norm,
                    conf_pct,
                    "Conflicting Signals Detected",
                    "Linguistic pattern matches authentic prose, but retrieved references flag factual contradictions.",
                    f"The classifier scored the text as likely real ({conf_pct}%), yet {contradicting} retrieved source(s) indicate contradictions or debunking coverage.",
                )
            if conf_pct >= 70.0 and supporting >= 1:
                return (
                    "SUPPORTED",
                    predicted_class,
                    conf_norm,
                    conf_pct,
                    "Supported by Model & Evidence",
                    "Both the trained ML classifier and retrieved reference sources support this claim.",
                    f"The bilingual ML pipeline classified this material as authentic ({conf_pct}% confidence) alongside {supporting} corroborating source(s).",
                )
            if has_sensational_cues or conf_pct < 62.0:
                return (
                    "INCONCLUSIVE",
                    predicted_class,
                    conf_norm,
                    conf_pct,
                    "Inconclusive Signal",
                    "Model confidence is moderate or stylistic exaggeration cues are present without strong source consensus.",
                    f"The classifier leaned authentic ({conf_pct}%), but confidence is below the strict verification threshold or contains sensationalist wording.",
                )
            return (
                "INCONCLUSIVE",
                predicted_class,
                conf_norm,
                conf_pct,
                "AI Pattern Authentic • Uncorroborated",
                "Writing pattern resembles legitimate journalism, though no matching external reference was retrieved.",
                f"Model classification leaned Real ({conf_pct}% confidence), but no external corroborating report was matched in the local corpus or search fallback.",
            )

        # Model predicted Fake
        if supporting > 0:
            return (
                "MISLEADING",
                predicted_class,
                conf_norm,
                conf_pct,
                "Mixed Evidence & Stylistic Red Flags",
                "Language matches misinformation indicators despite overlap with some published reports.",
                f"The ML classifier flagged fake/misleading linguistic markers ({conf_pct}% confidence), even though {supporting} source(s) share topical overlap.",
            )
        if conf_pct >= 68.0:
            return (
                "FALSE",
                predicted_class,
                conf_norm,
                conf_pct,
                "Likely False / Misinformation",
                "Linguistic classification aligns with misinformation patterns with no corroborating evidence.",
                f"The trained ML pipeline flagged misinformation patterns at {conf_pct}% confidence and no verifying sources corroborated the claim.",
            )
        return (
            "INCONCLUSIVE",
            predicted_class,
            conf_norm,
            conf_pct,
            "Borderline Suspicious Pattern",
            "Low-confidence anomaly detected without conclusive external verification.",
            f"Classifier leaned toward misinformation signals ({conf_pct}%), though confidence remains moderate.",
        )

    def _finalize_text_or_url_report(
        self,
        verification_type: str,
        submitted_content: str,
        display_title: str,
        analysis_text: str,
        language: str,
        url_details: Optional[Dict[str, Any]] = None,
        t_start: Optional[float] = None,
    ) -> Dict[str, Any]:
        start_time = t_start if t_start is not None else time.perf_counter()

        raw_lang = (language or "auto").lower().strip()
        if raw_lang in ("auto", "detect", ""):
            lang_source = f"{display_title} {analysis_text}".strip()
            lang_code = detect_language(lang_source)
        elif raw_lang == "bn":
            lang_code = "bn"
        else:
            lang_code = "en"
        lang_name = "Bangla" if lang_code == "bn" else "English"

        model_loaded = (
            self.classifier.is_bangla_ready if lang_code == "bn" else self.classifier.is_english_ready
        )
        corpus_indexed = (
            self.retriever.is_bangla_indexed if lang_code == "bn" else self.retriever.is_english_indexed
        )

        raw_verdict, raw_conf_pct, model_note = self.classifier.predict(analysis_text, language=lang_code)
        explanations = self.classifier.explain_patterns(analysis_text, language=lang_code)
        matches_raw = self.retriever.find_matches(analysis_text, language=lang_code, top_k=3)

        analyzed_sources, supporting, contradicting, unverified_cnt = self._build_sources_and_overview(
            matches_raw, analysis_text
        )

        (
            verdict,
            predicted_class,
            conf_norm,
            conf_pct,
            status_label,
            summary,
            explanation_text,
        ) = self._synthesize_text_verdict(
            raw_prediction=raw_verdict,
            raw_confidence_pct=raw_conf_pct,
            model_loaded=model_loaded,
            input_text=analysis_text,
            lang_code=lang_code,
            supporting=supporting,
            contradicting=contradicting,
            analyzed_sources=analyzed_sources,
            model_note=model_note,
        )

        # Ensure Unverified detail count reflects missing corroboration accurately
        if len(analyzed_sources) == 0 and verdict in ("UNVERIFIED", "INCONCLUSIVE"):
            unverified_cnt = max(1, unverified_cnt)

        processing_time = round(time.perf_counter() - start_time, 3)
        verification_id = uuid.uuid4().hex[:12]
        created_at = _utc_now_iso()

        model_name = (
            "BanFakeNews Word+Char TF-IDF + LogisticRegression"
            if lang_code == "bn"
            else "ISOT Word TF-IDF + LogisticRegression"
        )
        pipeline_desc = (
            f"{model_name} + Hybrid Corpus/Live Retrieval"
            if model_loaded
            else "Heuristic Pattern + Hybrid Retrieval (ML Model Offline)"
        )

        report = {
            "success": True,
            "verification_id": verification_id,
            "verification_type": verification_type,
            "submitted_content": submitted_content,
            "result": {
                "verdict": verdict,
                "predicted_class": predicted_class,
                "confidence": conf_norm,
                "confidence_percent": conf_pct,
                "status_label": status_label,
                "summary": summary,
            },
            "language": lang_name,
            "language_code": lang_code,
            "evidence": {
                "supporting_sources": supporting,
                "contradicting_sources": contradicting,
                "unverified_details": unverified_cnt,
                "sources": analyzed_sources,
            },
            "key_insights": explanations,
            "explanation": explanation_text,
            "technical": {
                "model_name": model_name,
                "predicted_class": predicted_class,
                "confidence": conf_pct,
                "detected_language": f"{lang_name} ({lang_code})",
                "processing_time": processing_time,
                "pipeline": pipeline_desc,
                "model_loaded": model_loaded,
                "corpus_indexed": corpus_indexed,
            },
            "url_details": url_details,
            "image_forensics": None,
            "processing_time": processing_time,
            "created_at": created_at,
        }

        self.db.save_verification(
            verification_id=verification_id,
            verification_type=verification_type,
            title=display_title[:160],
            submitted_input=submitted_content[:2000],
            verdict=verdict,
            predicted_class=predicted_class,
            confidence=conf_pct,
            language=lang_name,
            processing_time=processing_time,
            created_at=created_at,
            report=report,
        )

        return report

    def verify_text(self, text: str, language: str = "auto") -> Dict[str, Any]:
        clean = (text or "").strip()
        first_line = clean.splitlines()[0] if clean else "Text Claim"
        title = (first_line[:110] + "...") if len(first_line) > 110 else first_line
        return self._finalize_text_or_url_report(
            verification_type="text",
            submitted_content=clean,
            display_title=title,
            analysis_text=clean,
            language=language,
        )

    def preview_url(self, url: str) -> Dict[str, Any]:
        scrape_res = ScraperService.scrape_article(url)
        if not scrape_res["success"]:
            raise ValueError(scrape_res["error"] or "Failed to extract article from URL.")

        content = scrape_res["content"]
        title = scrape_res["title"] or urlparse(scrape_res["url"]).netloc
        domain = urlparse(scrape_res["url"]).netloc
        if domain.startswith("www."):
            domain = domain[4:]
        words = len(re.findall(r"\S+", content))
        lang_code = detect_language(f"{title} {content[:1000]}")
        lang_name = "Bangla" if lang_code == "bn" else "English"

        return {
            "success": True,
            "url": scrape_res["url"],
            "domain": domain,
            "title": title,
            "author": scrape_res.get("author") or None,
            "publication_date": scrape_res.get("date") or None,
            "summary": (content[:380] + "...") if len(content) > 380 else content,
            "word_count": words,
            "detected_language": lang_name,
            "detected_language_code": lang_code,
        }

    def verify_url(self, url: str, language: str = "auto") -> Dict[str, Any]:
        t_start = time.perf_counter()
        scrape_res = ScraperService.scrape_article(url)
        if not scrape_res["success"]:
            raise ValueError(scrape_res["error"] or "Failed to extract article from URL.")

        content = scrape_res["content"]
        clean_url = scrape_res["url"]
        domain = urlparse(clean_url).netloc
        if domain.startswith("www."):
            domain = domain[4:]
        title = scrape_res["title"] or clean_url
        summary = (content[:420] + "...") if len(content) > 420 else content
        word_count = len(re.findall(r"\S+", content))

        url_details = {
            "original_url": clean_url,
            "domain": domain,
            "title": title,
            "author": scrape_res.get("author") or None,
            "publication_date": scrape_res.get("date") or None,
            "summary": summary,
            "word_count": word_count,
        }

        return self._finalize_text_or_url_report(
            verification_type="url",
            submitted_content=clean_url,
            display_title=title,
            analysis_text=content,
            language=language,
            url_details=url_details,
            t_start=t_start,
        )

    def verify_image(
        self,
        image_bytes: bytes,
        filename: Optional[str],
        content_type: Optional[str],
        quality: int = 90,
    ) -> Dict[str, Any]:
        t_start = time.perf_counter()
        analysis = self.image_detector.analyze_for_report(image_bytes=image_bytes, quality=quality)

        verification_id = uuid.uuid4().hex[:12]
        created_at = _utc_now_iso()

        # Persist uploaded original image & generated ELA visualization safely on filesystem
        fmt_ext_map = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "AVIF": ".avif"}
        fmt_upper = str(analysis["features"].get("format") or "").upper()
        ext = fmt_ext_map.get(fmt_upper) or mimetypes.guess_extension(content_type or "") or ".png"
        if not re.match(r"^\.[a-z0-9]{2,5}$", ext):
            ext = ".png"

        orig_filename = f"{verification_id}_orig{ext}"
        ela_filename = f"{verification_id}_ela.png"

        settings.UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        (settings.UPLOADS_DIR / orig_filename).write_bytes(image_bytes)
        if analysis.get("ela_png_bytes"):
            (settings.UPLOADS_DIR / ela_filename).write_bytes(analysis["ela_png_bytes"])
        else:
            ela_filename = None

        anomaly_flagged = bool(analysis["anomaly_flagged"])
        conf_pct = float(analysis.get("confidence", 50.0))
        conf_norm = round(conf_pct / 100.0, 4)

        verdict = "INCONCLUSIVE" if anomaly_flagged else "SUPPORTED"
        predicted_class = "anomaly_detected" if anomaly_flagged else "uniform_spectrum"
        status_label = analysis["review_badge"]
        summary = (
            "Localized JPEG compression discrepancy detected; visual inspection required."
            if anomaly_flagged
            else "No concentrated JPEG error-level compression discrepancy flagged."
        )

        features = analysis["features"]
        dimensions = f"{features['width']} x {features['height']} px"
        mode_name = str(analysis.get("mode", "heuristic_baseline"))
        model_label = (
            "ELA LogisticRegression Pipeline"
            if mode_name == "ml_logistic_regression"
            else "ELA Heuristic Baseline"
        )
        processing_time = round(time.perf_counter() - t_start, 3)

        image_forensics_payload = {
            "filename": filename or "uploaded_image",
            "content_type": content_type or f"image/{fmt_upper.lower()}",
            "original_image_url": f"/api/uploads/{orig_filename}",
            "ela_image_url": f"/api/uploads/{ela_filename}" if ela_filename else None,
            "dimensions": dimensions,
            "width": features["width"],
            "height": features["height"],
            "format": features["format"],
            "quality": features["quality"],
            "metadata": analysis["metadata"],
            "ela_metrics": {
                "ela_mean": features["ela_mean"],
                "ela_std": features["ela_std"],
                "ela_max": features["ela_max"],
                "high_error_ratio": features["high_error_ratio"],
            },
            "detected_anomalies": analysis["detected_anomalies"],
            "manipulation_indicators": analysis["manipulation_indicators"],
            "forensic_assessment": analysis["forensic_assessment"],
            "review_badge": analysis["review_badge"],
        }

        report = {
            "success": True,
            "verification_id": verification_id,
            "verification_type": "image",
            "submitted_content": filename or "Uploaded Image",
            "result": {
                "verdict": verdict,
                "predicted_class": predicted_class,
                "confidence": conf_norm,
                "confidence_percent": conf_pct,
                "status_label": status_label,
                "summary": summary,
            },
            "language": features["format"],
            "language_code": "img",
            "evidence": {
                "supporting_sources": 0,
                "contradicting_sources": 0,
                "unverified_details": 1 if anomaly_flagged else 0,
                "sources": [],
            },
            "key_insights": analysis["detected_anomalies"] + analysis["manipulation_indicators"],
            "explanation": analysis["forensic_assessment"],
            "technical": {
                "model_name": model_label,
                "predicted_class": predicted_class,
                "confidence": conf_pct,
                "detected_language": f"Image ({features['format']})",
                "processing_time": processing_time,
                "pipeline": f"Pillow ImageChops ELA (Q={features['quality']}) + {model_label}",
                "model_loaded": self.image_detector.model is not None,
                "corpus_indexed": False,
            },
            "url_details": None,
            "image_forensics": image_forensics_payload,
            "processing_time": processing_time,
            "created_at": created_at,
        }

        self.db.save_verification(
            verification_id=verification_id,
            verification_type="image",
            title=(filename or "Uploaded Image")[:160],
            submitted_input=(filename or "Uploaded Image")[:255],
            verdict=verdict,
            predicted_class=predicted_class,
            confidence=conf_pct,
            language=features["format"],
            processing_time=processing_time,
            created_at=created_at,
            report=report,
            original_image_file=orig_filename,
            ela_image_file=ela_filename,
        )

        return report

    def delete_verification_and_files(self, verification_id: str) -> bool:
        deleted, files = self.db.delete_verification(verification_id)
        if not deleted:
            return False
        for fname in files:
            safe_name = Path(fname).name
            fpath = settings.UPLOADS_DIR / safe_name
            try:
                if fpath.is_file():
                    fpath.unlink()
            except Exception:
                pass
        return True

    def clear_history_and_files(self) -> None:
        files = self.db.clear_all()
        for fname in files:
            safe_name = Path(fname).name
            fpath = settings.UPLOADS_DIR / safe_name
            try:
                if fpath.is_file():
                    fpath.unlink()
            except Exception:
                pass
