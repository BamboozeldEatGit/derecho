# Derecho radar v1 ingester: Python in Docker, published on localhost only.
# Downloads NOAA MRMS MergedReflectivityQCComposite_00.50 GRIB2 files from the
# public S3 bucket noaa-mrms-pds, decodes them, and serves radar textures + meta
# for the Derecho radar overlay.
#
# Build from the repo root so the shared palette (lib/radar/palette.json) is
# copied in (npm run radar:ingest does this):
#   docker build -f radar/ingester/Dockerfile -t derecho-radar-ingester .
#   docker run -p 127.0.0.1:8077:8077 -v derecho-radar-replay:/app/replay derecho-radar-ingester
# Replay frames (archived MRMS for the bundled alert replay), once:
#   docker run --rm -v derecho-radar-replay:/app/replay derecho-radar-ingester python fetch_replay.py

FROM python:3.12-slim-bookworm

WORKDIR /app

# ecCodes C library for GRIB2 decoding (used by the eccodes/cfgrib packages).
RUN apt-get update && apt-get install -y --no-install-recommends \
    libeccodes-dev \
    libeccodes-data \
    && rm -rf /var/lib/apt/lists/*

COPY radar/ingester/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && python -c "import eccodes; print('ecCodes', eccodes.codes_get_api_version())"

COPY lib/radar/palette.json ./palette.json
COPY lib/radar/products.json lib/radar/nexrad-sites.json ./
COPY radar/ingester/radar_core.py radar/ingester/mrms.py radar/ingester/level3.py radar/ingester/products.py radar/ingester/ingest.py radar/ingester/fetch_replay.py ./
RUN mkdir -p /app/replay

ENV RADAR_PORT=8077
ENV RADAR_FRAMES_DIR=/app/frames
ENV RADAR_MAX_FRAMES=12
ENV RADAR_MAX_AGE_MIN=30
ENV RADAR_PALETTE_PATH=/app/palette.json
ENV RADAR_PRODUCTS_DIR=/app/product-frames
# Archived frames for replay mode (npm run radar:fetch-replay fills the
# derecho-radar-replay Docker volume mounted here; never baked into the image).
ENV RADAR_REPLAY_DIR=/app/replay

EXPOSE 8077

# Binds 0.0.0.0 inside the container; publish with -p 127.0.0.1:8077:8077 only.
CMD ["python", "ingest.py"]
