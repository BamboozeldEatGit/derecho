# Derecho radar v1 ingester — Python, runs in Docker, bound to localhost only.
# Downloads NOAA MRMS MergedReflectivityQCComposite_00.50 GRIB2 files from the
# public S3 bucket noaa-mrms-pds, decodes them, and serves radar textures + meta
# from a local HTTP endpoint for the Derecho radar overlay.

FROM python:3.12-slim

WORKDIR /app

# System dependencies for GRIB2 decoding (eccodes) and image encoding (libpng).
RUN apt-get update && apt-get install -y --no-install-recommends \
    libeccodes-tools \
    libeccodes-dev \
    libpng-dev \
    gcc \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY ingest.py .

# Bind to localhost only. Port 8077.
ENV RADAR_PORT=8077
ENV RADAR_FRAMES_DIR=/app/frames
ENV RADAR_MAX_FRAMES=12
ENV RADAR_MAX_AGE_MIN=30

EXPOSE 8077

CMD ["python", "ingest.py"]
