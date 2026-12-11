from app.core.config import settings
from app.services.classifier import ClassifierService
from app.services.database import VerificationDatabase
from app.services.image_detector import ImageDetectorService
from app.services.retriever import RetrieverService
from app.services.verifier import VerificationOrchestrator

_classifier = None
_retriever = None
_image_detector = None
_db = None
_orchestrator = None


def get_classifier() -> ClassifierService:
    global _classifier
    if _classifier is None:
        _classifier = ClassifierService()
    return _classifier


def get_retriever() -> RetrieverService:
    global _retriever
    if _retriever is None:
        _retriever = RetrieverService()
    return _retriever


def get_image_detector() -> ImageDetectorService:
    global _image_detector
    if _image_detector is None:
        _image_detector = ImageDetectorService(quality=90)
    return _image_detector


def get_database() -> VerificationDatabase:
    global _db
    if _db is None:
        _db = VerificationDatabase(settings.DATABASE_PATH)
    return _db


def get_orchestrator() -> VerificationOrchestrator:
    global _orchestrator
    if _orchestrator is None:
        _orchestrator = VerificationOrchestrator(
            classifier=get_classifier(),
            retriever=get_retriever(),
            image_detector=get_image_detector(),
            db=get_database(),
        )
    return _orchestrator
