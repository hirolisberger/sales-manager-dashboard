FROM ghcr.io/astral-sh/uv:0.13.6@sha256:8b7774a14bb3abde914fda03efcb83f1f7e9163124e5c13e7fb4cc825293f5fa AS uv
FROM public.ecr.aws/lambda/python:3.14@sha256:74ffd82f174393699f9377de4a74fe9a79e9f8aee42b7948b63a7cc18b600d97 AS build
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /build
COPY pyproject.toml uv.lock README.md ./
COPY src/ src/
RUN uv sync --locked --no-dev --no-editable --no-python-downloads --no-cache --python /var/lang/bin/python3.14

FROM public.ecr.aws/lambda/python:3.14@sha256:74ffd82f174393699f9377de4a74fe9a79e9f8aee42b7948b63a7cc18b600d97
COPY --from=build /build/.venv/lib/python3.14/site-packages/ /var/task/
CMD ["sales_manager_api.lambda_handler.handler"]
