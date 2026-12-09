from pydantic import BaseModel, ConfigDict


class SecurityOut(BaseModel):
    """API representation of a registered Security -- independent of
    SQLAlchemy persistence concerns, exposing only what a client needs.
    Field names match the ORM model's actual columns exactly; nothing
    here is invented.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    symbol: str
    name: str
    exchange: str
    is_active: bool


class SecurityListResponse(BaseModel):
    securities: list[SecurityOut]
