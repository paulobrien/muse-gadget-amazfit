FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends libopus0 ca-certificates && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir "cryptography>=46" "websockets>=15,<17"
WORKDIR /app
COPY .sdk/linux/src/musegadget ./musegadget
COPY .sdk/LICENSE ./SDK-LICENSE
COPY audio.py server.py ./
USER 65534
EXPOSE 8080
CMD ["python","-B","server.py"]
