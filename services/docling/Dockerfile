FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HOME=/tmp/huggingface \
    TORCH_HOME=/tmp/torch \
    OMP_NUM_THREADS=4

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       libgl1 \
       libglib2.0-0 \
       libgomp1 \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --system docling && useradd --system --gid docling --create-home docling

WORKDIR /app

# Install CPU-only PyTorch and TorchVision first so Docling never pulls NVIDIA CUDA wheels
RUN pip install --no-cache-dir \
    --index-url https://download.pytorch.org/whl/cpu \
    torch==2.15.0 \
    torchvision==0.29.1

COPY requirements.txt .
RUN pip install --no-cache-dir \
    --extra-index-url https://download.pytorch.org/whl/cpu \
    -r requirements.txt

COPY app ./app

RUN chown -R docling:docling /app \
    && if [ -d /usr/local/lib/python3.12/site-packages/rapidocr/models ]; then \
         chown -R docling:docling /usr/local/lib/python3.12/site-packages/rapidocr/models; \
       fi
USER docling

# Internal sidecar only (never exposed publicly)
EXPOSE 8001

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
