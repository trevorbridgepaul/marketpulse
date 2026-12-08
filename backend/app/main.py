from fastapi import FastAPI

from app.routes.securities import router as securities_router

app = FastAPI(title="MarketPulse API")

app.include_router(securities_router)


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}
