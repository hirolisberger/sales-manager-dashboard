"""ASGI app: liveness and products, sales and reports."""

import hmac
from secrets import token_bytes

from fastapi import Depends, FastAPI

from sales_manager_api.auth import CognitoAuth, require_admin
from sales_manager_api.auth_routes import router as auth_router
from sales_manager_api.errors import install_error_handlers
from sales_manager_api.export_routes import router as export_router
from sales_manager_api.import_routes import router as import_router
from sales_manager_api.middleware import RequestContextMiddleware
from sales_manager_api.product_routes import router as product_router
from sales_manager_api.report_routes import router as report_router
from sales_manager_api.sale_routes import router as sale_router
from sales_manager_api.schemas import HealthResponse
from sales_manager_api.settings import Settings, load_settings


def create_app(
    settings: Settings | None = None, *, signing_key: bytes | None = None
) -> FastAPI:
    app = FastAPI(
        title="Sales Manager API",
        debug=False,
        openapi_url=None,
        docs_url=None,
        redoc_url=None,
    )
    app.state.settings = settings if settings is not None else load_settings()
    deployed = signing_key is not None
    if deployed and (app.state.settings.app_env != "aws" or len(signing_key) < 32):
        raise ValueError("Invalid signing key configuration")
    app.state.auth = CognitoAuth(app.state.settings, deployed=deployed)
    app.include_router(auth_router)

    # Domain separation for warm and cold API instances. Local keys stay ephemeral.
    def cursor_key(resource: bytes) -> bytes:
        if signing_key is None:
            return token_bytes(32)
        return hmac.digest(
            signing_key, b"sales-manager:cursor:v1:" + resource, "sha256"
        )

    app.state.product_cursor_key = cursor_key(b"products")
    app.state.sale_cursor_key = cursor_key(b"sales")
    app.state.revision_cursor_key = cursor_key(b"revisions")
    install_error_handlers(app)
    app.add_middleware(RequestContextMiddleware)
    app.include_router(product_router, dependencies=[Depends(require_admin)])
    app.include_router(sale_router, dependencies=[Depends(require_admin)])
    app.include_router(report_router, dependencies=[Depends(require_admin)])
    app.include_router(export_router, dependencies=[Depends(require_admin)])
    app.include_router(import_router, dependencies=[Depends(require_admin)])

    @app.get("/health", response_model=HealthResponse, operation_id="getHealth")
    async def health() -> HealthResponse:
        # Liveness must not depend on credentials or external AWS availability.
        return HealthResponse()

    return app
