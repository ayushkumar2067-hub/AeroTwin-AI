"""Central configuration. Every value here is an engineering choice, not an official standard,
unless a source is named."""
import math
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ON_VERCEL = bool(os.environ.get("VERCEL"))  # Vercel sets this; its file system is read-only but /tmp
RAW_DIR = (Path(os.environ["AEROTWIN_CACHE_DIR"]) if os.environ.get("AEROTWIN_CACHE_DIR")
           else Path("/tmp/aerotwin-raw") if ON_VERCEL
           else ROOT / "data" / "raw")       # cached API responses (refreshed on demand)
DEMO_DIR = ROOT / "data" / "demo"        # committed offline snapshot of raw inputs
FRONTEND_DIR = ROOT / "frontend"

# Study area: central Bengaluru (south, west, north, east) in WGS84 degrees.
BBOX = (12.86, 77.48, 13.10, 77.72)
CELL_KM = 1.0
LAT0 = (BBOX[0] + BBOX[2]) / 2
LON0 = (BBOX[1] + BBOX[3]) / 2
KM_PER_DEG_LAT = 110.57
KM_PER_DEG_LON = 111.32 * math.cos(math.radians(LAT0))

# Time windows
PAST_DAYS = 5            # history used for trend fitting, residual decay and backtests
FORECAST_HOURS = 48
NOWCAST_HOURS = 24       # past frames shown on the map (needed for rolling 24 h means)

# Health thresholds (India NAAQS 24-hour PM2.5 standard = 60 ug/m3, CPCB)
PM25_THRESHOLD = 60.0
INTERVAL_Z = 1.645       # 90 % central interval

# Sensor planner
SENSOR_UNIT_COST_INR = 60000   # ASSUMPTION for a calibrated low-cost PM2.5 node incl. install; edit freely

OPENAQ_API_KEY = os.environ.get("OPENAQ_API_KEY", "").strip()
USER_AGENT = "AeroTwinPrototype/0.2 (hackathon research prototype)"

# CPCB continuous monitoring stations in/near the study area.
# Coordinates are APPROXIMATE (public listings); verify against CPCB before operational use.
CPCB_STATIONS = [
    ("BTM Layout", 12.9135, 77.5951),
    ("Bapuji Nagar", 12.9518, 77.5396),
    ("City Railway Station", 12.9776, 77.5713),
    ("Hebbal", 13.0291, 77.5853),
    ("Hombegowda Nagar", 12.9384, 77.5954),
    ("Jayanagar 5th Block", 12.9209, 77.5847),
    ("Peenya", 13.0273, 77.4945),
    ("Silk Board", 12.9174, 77.6229),
    ("Sanegurava Halli", 12.9908, 77.5432),
    ("BWSSB Kadabesanahalli", 12.9351, 77.6815),
    ("RVCE-Mailasandra", 12.9220, 77.5022),
    ("Shivapura Peenya", 13.0285, 77.5181),
    ("Kasturi Nagar", 13.0036, 77.6600),
]


def to_km(lat, lon):
    """Local equirectangular projection (km) around the study-area centre."""
    return (lon - LON0) * KM_PER_DEG_LON, (lat - LAT0) * KM_PER_DEG_LAT
