# Build the lightweight version of Steam's original Black Hole loop. The runtime
# image does not include ffmpeg or the uncompressed source download.
FROM python:3.12-slim AS poster-media
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
RUN python -c "import hashlib, urllib.request; data=urllib.request.urlopen('https://cdn.fastly.steamstatic.com/steamcommunity/public/images/items/1263950/4d466f77edf3265a253fba79d47bc91a37e34920.webm', timeout=30).read(3000000); assert hashlib.sha256(data).hexdigest() == '1464583e930c346a1db34a46d94fdc76d56d24a4845848973dddbe4368832b5b'; open('/tmp/steam-loop.webm','wb').write(data)"
RUN ffprobe -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate /tmp/steam-loop.webm \
    && ffmpeg -nostdin -hide_banner -loglevel error -i /tmp/steam-loop.webm -an \
       -vf "fps=15,scale=640:-2:flags=lanczos" -c:v libvpx -pix_fmt yuv420p \
       -b:v 250k -crf 20 -g 60 -threads 2 /tmp/deck-loop-wide.webm \
    && ffmpeg -nostdin -hide_banner -loglevel error -i /tmp/steam-loop.webm -an \
       -vf "fps=15,crop=trunc(ih*9/16/2)*2:ih,scale=384:684:flags=lanczos,setsar=1" \
       -c:v libvpx -pix_fmt yuv420p -b:v 275k -crf 20 -g 60 -threads 2 /tmp/deck-loop-portrait.webm

FROM python:3.12-slim
WORKDIR /app
RUN mkdir /data && chown 65532:65532 /data
COPY --chown=65532:65532 app.py ./
COPY --chown=65532:65532 static/ ./static/
COPY --from=poster-media --chown=65532:65532 /tmp/deck-loop-wide.webm /tmp/deck-loop-portrait.webm ./static/
USER 65532:65532
ENV HOST=0.0.0.0 PORT=3000 DATA_DIR=/data PYTHONUNBUFFERED=1
EXPOSE 3000
CMD ["python", "app.py"]
