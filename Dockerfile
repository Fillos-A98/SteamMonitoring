FROM python:3.12-slim
WORKDIR /app
RUN mkdir /data && chown 65532:65532 /data
COPY --chown=65532:65532 app.py ./
COPY --chown=65532:65532 static/ ./static/
USER 65532:65532
ENV HOST=0.0.0.0 PORT=3000 DATA_DIR=/data PYTHONUNBUFFERED=1
EXPOSE 3000
CMD ["python", "app.py"]
