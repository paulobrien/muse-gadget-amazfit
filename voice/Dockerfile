FROM python:3.13-slim AS matte
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev
COPY matte.c /matte.c
RUN gcc -Wall -Werror -O3 -o /matte /matte.c

FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends libopus0 ca-certificates && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir imageio-ffmpeg==0.6.0 "cryptography>=46" "websockets>=15,<17"
WORKDIR /app
COPY .sdk/linux/src/musegadget ./musegadget
COPY .sdk/LICENSE ./SDK-LICENSE
COPY audio.py dialog.py delivery.py portrait.py server.py ./
COPY --from=matte /matte /app/matte
USER 65534
EXPOSE 8080
CMD ["python","-B","server.py"]
