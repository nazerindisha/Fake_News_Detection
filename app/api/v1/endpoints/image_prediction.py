from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from app.api.verify_router import validate_and_read_image
from app.services.container import get_image_detector

router = APIRouter()


@router.post("/predict-image", tags=["Image Forensics"])
async def predict_image(
    file: UploadFile = File(...),
    quality: int = Query(default=90, ge=10, le=100),
):
    image_bytes = await validate_and_read_image(file)
    image_detector = get_image_detector()

    try:
        result = image_detector.predict(image_bytes=image_bytes, quality=quality)
        result["filename"] = file.filename
        result["content_type"] = file.content_type
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to analyze uploaded image.")