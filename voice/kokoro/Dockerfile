# syntax=docker/dockerfile:1.7
# Derecho Kokoro speech service (CPU only). Build context: voice/kokoro (docker-compose.yml).
#   docker compose up -d --build kokoro
FROM python:3.12-slim-bookworm
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# Kokoro-82M v1.0 ONNX weights and voices from the kokoro-onnx release
# (weights Apache-2.0, runtime MIT). About 350 MB; checksums pinned.
ADD --checksum=sha256:7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5 \
    https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx /app/models/kokoro-v1.0.onnx
ADD --checksum=sha256:bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d \
    https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin /app/models/voices-v1.0.bin
COPY server.py .
ENV KOKORO_HOST=0.0.0.0 KOKORO_PORT=8880 PYTHONUNBUFFERED=1
EXPOSE 8880
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8880/health', timeout=4).status == 200 else 1)"
CMD ["python", "server.py"]
