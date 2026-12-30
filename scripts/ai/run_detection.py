#!/usr/bin/env python3
"""Détection d'objets et segmentation locale par modèles vision ouverts (GPU).

Modèles téléchargés dans le cache Hugging Face (aucune donnée Google n'est publiée) :
  - nvidia/segformer-b2-finetuned-ade-512-512 : segmentation sémantique ADE20k (bâtiments, arbres, eau, routes…) ;
  - depth-anything/Depth-Anything-V2-Small-hf : carte de profondeur relative (indice de hauteur/canopée) ;
  - IDEA-Research/grounding-dino-tiny : détection zero-shot par invite textuelle (building, bridge, tree, water…).
Entrée : orthomosaïque locale data/ortho/montreal-centre.jpg (+ .json bbox) ou --ortho.
Sortie locale : cache/ai/detections/{detections.json, segformer-mask.png, depth.png, preview-segmentation.jpg}
+ data/3d-model/ai-detections.json (boîtes/objets pour la file d'annotation et l'affichage éventuel).
Étiquetage honnête : sorties de modèles pré-entraînés, indicatives, non validées terrain ; aucune publication.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "cache" / "ai" / "detections"
SEG_MODEL = "nvidia/segformer-b0-finetuned-ade-512-512"
DEPTH_MODEL = "depth-anything/Depth-Anything-V2-Small-hf"
DINO_MODEL = "IDEA-Research/grounding-dino-tiny"

# Groupes d'objets utiles à HyperMap (libellés ADE20k → groupe)
CLASS_GROUPS = {
    "building": "buildings", "house": "buildings", "skyscraper": "buildings", "hut": "buildings", "wall": "buildings",
    "tree": "trees", "plant": "trees", "flora": "trees", "palm": "trees",
    "road": "roads", "street": "roads", "path": "roads", "runway": "roads", "bridge": "roads",
    "water": "water", "sea": "water", "river": "water", "lake": "water", "waterfall": "water",
    "grass": "vegetation", "field": "vegetation", "earth": "ground", "ground": "ground", "pavement": "ground",
    "car": "vehicles", "bus": "vehicles", "truck": "vehicles", "boat": "vehicles", "ship": "vehicles",
}
GROUP_COLORS = {
    "buildings": (255, 110, 80), "trees": (50, 190, 90), "roads": (255, 200, 70), "water": (80, 160, 255),
    "vegetation": (120, 210, 90), "ground": (170, 160, 150), "vehicles": (255, 80, 220), "other": (90, 90, 90),
}


def pick_device() -> torch.device:
    if torch.cuda.is_available():
        # GPU 1 en priorité (GPU 0 souvent utilisé par le bureau/affichage), sinon GPU 0.
        idx = 1 if torch.cuda.device_count() > 1 else 0
        return torch.device(f"cuda:{idx}")
    return torch.device("cpu")


def max_tensor_dtype_kwargs():
    return {"dtype": torch.float16} if torch.cuda.is_available() else {}


def load_image(path: Path, max_side: int = 1024) -> tuple[Image.Image, Image.Image, float]:
    im = Image.open(path).convert("RGB")
    w, h = im.size
    scale = min(1.0, max_side / max(w, h))
    small = im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS) if scale < 1 else im.copy()
    return im, small, scale


def run_segformer(small: Image.Image, device: torch.device, full_size: tuple[int, int]):
    from transformers import AutoImageProcessor, AutoModelForSemanticSegmentation
    t = time.time()
    proc = AutoImageProcessor.from_pretrained(SEG_MODEL)
    model = AutoModelForSemanticSegmentation.from_pretrained(SEG_MODEL, **max_tensor_dtype_kwargs()).to(device).eval()
    inputs = proc(images=small, return_tensors="pt").to(device)
    if device.type == "cuda":
        inputs = {k: (v.half() if torch.is_floating_point(v) and k == "pixel_values" else v) for k, v in inputs.items()}
    with torch.inference_mode():
        logits = model(**inputs).logits
    up = torch.nn.functional.interpolate(logits, size=(full_size[1], full_size[0]), mode="bilinear", align_corners=False)
    pred = up.argmax(dim=1)[0].detach().cpu().numpy().astype(np.int32)
    id2label = model.config.id2label
    labels = [str(id2label.get(i, i)) for i in range(int(pred.max()) + 1)]
    # carte des groupes
    group_names = sorted(set(CLASS_GROUPS.values()))
    gid = {g: i + 1 for i, g in enumerate(group_names)}
    group_map = np.zeros_like(pred, dtype=np.uint8)
    for idx, label in enumerate(labels):
        grp = CLASS_GROUPS.get(label.lower().strip())
        if grp:
            group_map[pred == idx] = gid[grp]
    del model
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    return pred, group_map, labels, group_names, round(time.time() - t, 1)


def components_for_group(group_map: np.ndarray, gid_value: int, group_name: str, bbox: dict, min_area: int = 120, max_objects: int = 800):
    mask = group_map == gid_value
    lab, n = ndimage.label(mask)
    if n == 0:
        return []
    objs = ndimage.find_objects(lab)
    areas = ndimage.sum(mask, lab, index=np.arange(1, n + 1))
    H, W = mask.shape
    out = []
    for idx in np.argsort(areas)[::-1][:max_objects]:
        a = float(areas[idx])
        if a < min_area:
            continue
        sl = objs[idx]
        if sl is None:
            continue
        y0, y1, x0, x1 = sl[0].start, sl[0].stop, sl[1].start, sl[1].stop
        cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
        lon = bbox["west"] + (cx / W) * (bbox["east"] - bbox["west"])
        # conversion latitude simple (ortho EPSG:3857 → approximation locale suffisante pour des boîtes)
        lat = bbox["north"] - (cy / H) * (bbox["north"] - bbox["south"])
        out.append({
            "class": group_name, "areaPx": int(a), "areaM2": round(a * (1.0), 1),
            "bboxPx": [int(x0), int(y0), int(x1), int(y1)],
            "bboxWgs84": [round(bbox["west"] + (x0 / W) * (bbox["east"] - bbox["west"]), 5), round(bbox["north"] - (y1 / H) * (bbox["north"] - bbox["south"]), 5), round(bbox["west"] + (x1 / W) * (bbox["east"] - bbox["west"]), 5), round(bbox["north"] - (y0 / H) * (bbox["north"] - bbox["south"]), 5)],
            "center": {"lon": round(lon, 5), "lat": round(lat, 5)},
            "confidence": 0.6,  # confiance proxy (pas de probabilité calibrée par composante)
        })
    return out


def run_depth(small: Image.Image, device: torch.device, full_size: tuple[int, int]):
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation
    t = time.time()
    proc = AutoImageProcessor.from_pretrained(DEPTH_MODEL)
    model = AutoModelForDepthEstimation.from_pretrained(DEPTH_MODEL, **max_tensor_dtype_kwargs()).to(device).eval()
    inputs = proc(images=small, return_tensors="pt").to(device)
    if device.type == "cuda":
        inputs = {k: (v.half() if torch.is_floating_point(v) and k == "pixel_values" else v) for k, v in inputs.items()}
    with torch.inference_mode():
        out = model(**inputs).predicted_depth
    out = torch.nn.functional.interpolate(out.unsqueeze(1), size=(full_size[1], full_size[0]), mode="bicubic", align_corners=False)[0, 0].detach().cpu().numpy()
    p1, p99 = np.percentile(out, [1, 99])
    norm = np.clip((out - p1) / (p99 - p1 + 1e-6), 0, 1)
    del model
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    return norm, out, round(time.time() - t, 1)


def run_grounding_dino(small: Image.Image, device: torch.device, bbox: dict, text: str = "building. house. bridge. tree. road. water."):
    from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection
    t = time.time()
    proc = AutoProcessor.from_pretrained(DINO_MODEL)
    model = AutoModelForZeroShotObjectDetection.from_pretrained(DINO_MODEL, **max_tensor_dtype_kwargs()).to(device).eval()
    inputs = proc(images=small, text=text, return_tensors="pt").to(device)
    if device.type == "cuda":
        for k, v in list(inputs.items()):
            if k == "pixel_values" and torch.is_floating_point(v):
                inputs[k] = v.half()
    with torch.inference_mode():
        outputs = model(**inputs)
    try:
        results = proc.post_process_grounded_object_detection(outputs, inputs.input_ids, threshold=0.12, text_threshold=0.12, target_sizes=[small.size[::-1]])[0]
    except TypeError:
        results = proc.post_process_grounded_object_detection(outputs, inputs.input_ids, box_threshold=0.12, text_threshold=0.12, target_sizes=[small.size[::-1]])[0]
    W, H = small.size
    dets = []
    for score, label, box in zip(results.get("scores", []), results.get("labels", []), results.get("boxes", [])):
        x0, y0, x1, y1 = [float(v) for v in box]
        raw_label = str(label).lower()
        clean_label = next((k for k in ("building", "bridge", "tree", "road", "water") if k in raw_label), raw_label)
        dets.append({
            "label": clean_label,
            "rawLabel": raw_label,
            "score": round(float(score), 4),
            "bboxPxSmall": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)],
            "bboxWgs84": [round(bbox["west"] + (x0 / W) * (bbox["east"] - bbox["west"]), 5), round(bbox["north"] - (y1 / H) * (bbox["north"] - bbox["south"]), 5), round(bbox["west"] + (x1 / W) * (bbox["east"] - bbox["west"]), 5), round(bbox["north"] - (y0 / H) * (bbox["north"] - bbox["south"]), 5)],
        })
    dets.sort(key=lambda d: d["score"], reverse=True)
    dets = dets[:300]
    del model
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    return dets, round(time.time() - t, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ortho", default=str(ROOT / "data" / "ortho" / "montreal-centre"))
    ap.add_argument("--skip-dino", action="store_true")
    ap.add_argument("--skip-depth", action="store_true")
    ap.add_argument("--skip-seg", action="store_true")
    args = ap.parse_args()
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    ortho = Path(args.ortho)
    meta = json.loads(ortho.with_suffix(".json").read_text(encoding="utf-8"))
    bbox = meta["bboxWgs84"]
    full, small, scale = load_image(ortho.with_suffix(".jpg"), max_side=1024)
    device = pick_device()
    print(f"[ai-detection] device={device} ortho={full.size} small={small.size}", flush=True)
    result = {
        "version": 1, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "device": str(device), "sourceOrtho": str(ortho.relative_to(ROOT)),
        "bboxWgs84": bbox, "fullSize": list(full.size),
        "models": {"segmentation": SEG_MODEL, "depth": DEPTH_MODEL, "detection": DINO_MODEL},
        "caveats": [
            "Sorties de modèles pré-entraînés sur orthophoto locale : indicatives, non validées terrain.",
            "Confiance de segmentation = proxy ; boîtes Grounding DINO = zero-shot avec invite textuelle.",
            "Profondeur = relative (Depth Anything V2), pas une mesure métrique.",
            "Données locales (cache/data ignorés par Git) ; aucune image Google publiée.",
        ],
    }
    group_names = []
    if not args.skip_seg:
        pred, group_map, labels, group_names, dt = run_segformer(small, device, full.size)
        Image.fromarray(group_map).save(OUT / "segformer-mask.png")
        # palette de prévisualisation
        colors = np.zeros((*group_map.shape, 3), dtype=np.uint8)
        for i, g in enumerate(group_names):
            colors[group_map == i + 1] = GROUP_COLORS.get(g, GROUP_COLORS["other"])
        arr = np.asarray(full, dtype=np.float32)
        blend = (arr * 0.55 + colors.astype(np.float32) * 0.45).astype(np.uint8)
        Image.fromarray(blend).save(OUT / "preview-segmentation.jpg", quality=86)
        total = group_map.size
        groups_stats = {g: round(float((group_map == i + 1).sum()) / total * 100, 2) for i, g in enumerate(group_names)}
        objects = {}
        for i, g in enumerate(group_names):
            if g in ("buildings", "trees", "water", "roads"):
                objects[g] = components_for_group(group_map, i + 1, g, bbox)
        result["segmentation"] = {"classes": len(labels), "groupsPercent": groups_stats, "groupMask": {g: i + 1 for i, g in enumerate(group_names)}, "objects": {k: len(v) for k, v in objects.items()}, "durationSeconds": dt}
        result["objects"] = objects
        print(f"[ai-detection] segformer {dt}s groupes={groups_stats}", flush=True)
    if not args.skip_depth:
        norm, raw, dt = run_depth(small, device, full.size)
        Image.fromarray((norm * 65535).astype(np.uint16)).save(OUT / "depth.png")
        # prévisualisation colorée simple
        g = (norm * 255).astype(np.uint8)
        Image.fromarray(np.dstack([g, g, g])).save(OUT / "preview-depth.jpg", quality=86)
        result["depth"] = {"min": float(raw.min()), "max": float(raw.max()), "mean": float(raw.mean()), "durationSeconds": dt, "note": "profondeur relative normalisée [0,1] dans depth.png (PNG 16 bits)"}
        print(f"[ai-detection] depth {dt}s", flush=True)
    if not args.skip_dino:
        try:
            dets, dt = run_grounding_dino(small, device, bbox)
            result["groundingDino"] = {"count": len(dets), "detections": dets, "durationSeconds": dt, "prompt": "building. house. bridge. tree. road. water."}
            print(f"[ai-detection] grounding-dino {dt}s : {len(dets)} détections", flush=True)
        except Exception as exc:  # noqa: BLE001
            result["groundingDino"] = {"error": f"{type(exc).__name__}: {exc}", "detections": []}
            print(f"[ai-detection] grounding-dino ERREUR: {type(exc).__name__}: {str(exc)[:200]}", flush=True)
    result["durationSeconds"] = round(time.time() - t0, 1)
    (OUT / "detections.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    # fichier compact pour l'application / la file d'annotation
    compact = {
        "version": 1, "createdAt": result["createdAt"], "bboxWgs84": bbox,
        "source": "segformer-b0-ade20k + grounding-dino-tiny + depth-anything-v2-small",
        "segmentation": result.get("segmentation"), "depth": result.get("depth"),
        "buildings": (result.get("objects") or {}).get("buildings", []),
        "trees": (result.get("objects") or {}).get("trees", []),
        "water": (result.get("objects") or {}).get("water", []),
        "grounding": (result.get("groundingDino") or {}).get("detections", []),
    }
    target = ROOT / "data" / "3d-model" / "ai-detections.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(compact, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[ai-detection] terminé en {result['durationSeconds']} s -> {OUT.relative_to(ROOT)}/detections.json, {target.relative_to(ROOT)}", flush=True)


if __name__ == "__main__":
    main()
