FROM python:3.12-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git libsndfile1 libgomp1 build-essential && rm -rf /var/lib/apt/lists/*
COPY engine/requirements.txt engine/ai.txt engine/
RUN pip install --no-cache-dir -r engine/ai.txt boto3 runpod
COPY engine/*.py engine/
COPY web/public/ web/public/
COPY hosted/ hosted/
COPY runpod/handler.py runpod/
CMD ["python", "-u", "-m", "runpod.handler"]
