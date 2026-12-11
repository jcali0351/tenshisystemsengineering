"""The painted Earth for World Pulse's "Natural colour" layer: data/globe/earth-paint-2k.jpg and -4k.jpg.

NASA's Blue Marble with shaded relief and sea-floor depth (public domain, through NASA GIBS), softened into broad
brush-like patches (mean-shift and edge-preserving smoothing), the colour lifted a little, and a faint horizontal brush
grain laid over it. Run: python tools/globe-paint.py  (needs opencv-python and numpy)."""
import os, urllib.request
import cv2, numpy as np

OUT = os.path.join(os.path.dirname(__file__), "..", "data", "globe")
URL = ("https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap"
       "&LAYERS=BlueMarble_ShadedRelief_Bathymetry&STYLES=&FORMAT=image/jpeg&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=4096&HEIGHT=2048")
im = cv2.imdecode(np.frombuffer(urllib.request.urlopen(URL, timeout=120).read(), np.uint8), cv2.IMREAD_COLOR)
p = cv2.pyrMeanShiftFiltering(im, 6, 18)
p = cv2.edgePreservingFilter(p, flags=1, sigma_s=30, sigma_r=0.25)
hsv = cv2.cvtColor(p, cv2.COLOR_BGR2HSV).astype(np.float32)
hsv[..., 1] = np.clip(hsv[..., 1] * 1.18, 0, 255); hsv[..., 2] = np.clip(hsv[..., 2] * 1.06 + 4, 0, 255)
p = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
g = cv2.GaussianBlur(np.random.default_rng(3).normal(0, 1, im.shape[:2]).astype(np.float32), (0, 0), 1.2)
p = np.clip(p.astype(np.float32) * (1 + cv2.blur(g, (9, 1))[..., None] * 0.035), 0, 255).astype(np.uint8)
q = [cv2.IMWRITE_JPEG_QUALITY, 84, cv2.IMWRITE_JPEG_PROGRESSIVE, 1]
cv2.imwrite(os.path.join(OUT, "earth-paint-4k.jpg"), p, q)
cv2.imwrite(os.path.join(OUT, "earth-paint-2k.jpg"), cv2.resize(p, (2048, 1024), interpolation=cv2.INTER_AREA), q)
