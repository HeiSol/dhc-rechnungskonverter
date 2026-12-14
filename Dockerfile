# Web-Version des Rechnungskonverters (ohne Datenbank, temporäre Verarbeitung)
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    STREAMLIT_BROWSER_GATHER_USAGE_STATS=false \
    STREAMLIT_SERVER_HEADLESS=true \
    RK_DATA_DIR=/tmp/rk

# Tesseract OCR mit deutschem Sprachpaket
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .
RUN python tools/check_system.py

# Ohne Root-Rechte ausführen
RUN useradd --create-home appuser && mkdir -p /tmp/rk && chown -R appuser /tmp/rk
USER appuser

EXPOSE 8501
HEALTHCHECK CMD python -c "import urllib.request,os;urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8501\")}/_stcore/health')" || exit 1
CMD ["sh", "-c", "streamlit run web_app.py --server.address 0.0.0.0 --server.port ${PORT:-8501} --server.headless true --browser.gatherUsageStats false"]
