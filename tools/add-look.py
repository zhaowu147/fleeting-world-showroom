#!/usr/bin/env python3
"""FLEETING WORLD — Zero-Code Garment Onboarding Tool.

Usage:
  uv run --with pillow --with numpy python3 tools/add-look.py \\
    --id spring-wind \\
    --en "Spring Wind" \\
    --zh "春 · 风拂亚麻长裙" \\
    --front /path/to/front.jpg \\
    --back /path/to/back.jpg \\
    --swatches "#E8E0D5,#AFB39C,#B6BDC3,#E0CDA3,#7A8270"

Optional:
  --series four-seasons              (required for new looks in a grouped catalog)
  --tints "#4A5A46,#8C9A82,#E8E0D5"   (3 particle-wave colors; auto-derived from swatches if omitted)
  --piece /path/to/standalone.png     (optional standalone garment for left side of craft board)
  --macro /path/to/fabric-macro.jpg   (optional custom fabric close-up for top-right card)
  --craft /path/to/craft-detail.jpg   (optional custom detail photo for mid-right card)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import fcntl
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parent.parent
SHOWROOM_DIR = ROOT / "assets" / "showroom"
CATALOG_PATH = ROOT / "showroom-catalog.json"
TEMPLATE_PATH = SHOWROOM_DIR / "sp-model.webp"

SWIFT_MATTE = r'''
import Foundation
import Vision
import CoreImage
import AppKit

let args = CommandLine.arguments
guard args.count >= 3 else { fatalError("Usage: swift matte.swift <in> <out>") }
let inUrl = URL(fileURLWithPath: args[1])
let outUrl = URL(fileURLWithPath: args[2])

guard let ciImg = CIImage(contentsOf: inUrl) else { fatalError("Failed to load \(args[1])") }
let handler = VNImageRequestHandler(ciImage: ciImg, options: [:])
let req = VNGenerateForegroundInstanceMaskRequest()
try handler.perform([req])
guard let obs = req.results?.first else { fatalError("No foreground instance detected") }
let maskBuf = try obs.generateScaledMaskForImage(forInstances: obs.allInstances, from: handler)
let maskCI = CIImage(cvPixelBuffer: maskBuf)

let blend = CIFilter(name: "CIBlendWithMask")!
blend.setValue(ciImg, forKey: kCIInputImageKey)
blend.setValue(CIImage(color: .clear).cropped(to: ciImg.extent), forKey: kCIInputBackgroundImageKey)
blend.setValue(maskCI, forKey: kCIInputMaskImageKey)

let ctx = CIContext()
guard let outCI = blend.outputImage,
      let cgImg = ctx.createCGImage(outCI, from: ciImg.extent) else { fatalError("Render failed") }
let rep = NSBitmapImageRep(cgImage: cgImg)
let data = rep.representation(using: .png, properties: [:])!
try data.write(to: outUrl)
'''


def matte_image(src: Path, tmp_dir: Path) -> Image.Image:
    im = read_image(src, "RGBA")
    alpha = np.array(im)[:, :, 3]
    # Already transparent PNG/WebP? Skip Vision matting.
    if (alpha < 20).mean() > 0.08:
        return im
    out_png = tmp_dir / f"{src.stem}-matted.png"
    swift_file = tmp_dir / "matte.swift"
    if not swift_file.exists():
        swift_file.write_text(SWIFT_MATTE, encoding="utf-8")
    subprocess.run(["swift", str(swift_file), str(src), str(out_png)], check=True)
    raw = read_image(out_png, "RGBA")
    arr = np.array(raw, dtype=np.float32)
    arr[:, :, 3] = np.clip((arr[:, :, 3] - 14.0) * (255.0 / 241.0), 0, 255)
    return Image.fromarray(arr.astype(np.uint8), "RGBA")


def alpha_bbox(im: Image.Image) -> tuple[int, int, int, int]:
    al = np.array(im)[:, :, 3]
    ys = np.where(al.max(axis=1) > 20)[0]
    xs = np.where(al.max(axis=0) > 20)[0]
    if not len(xs) or not len(ys):
        raise ValueError("图片没有可见前景，无法对齐")
    return int(xs[0]), int(ys[0]), int(xs[-1]) + 1, int(ys[-1]) + 1


def align_to_template(im: Image.Image, ref: Image.Image) -> Image.Image:
    rx0, ry0, rx1, ry1 = alpha_bbox(ref)
    ref_h = ry1 - ry0
    ref_cx = (rx0 + rx1) // 2
    bx0, by0, bx1, by1 = alpha_bbox(im)
    crop = im.crop((bx0, by0, bx1, by1))
    available_width = 2 * min(ref_cx, ref.width - ref_cx)
    scale = min(ref_h / float(crop.height), available_width / float(crop.width))
    nw = max(1, int(round(crop.width * scale)))
    nh = max(1, int(round(crop.height * scale)))
    resized = crop.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", ref.size, (0, 0, 0, 0))
    canvas.alpha_composite(resized, (ref_cx - nw // 2, ry1 - nh))
    return canvas


def rounded_card(src_img: Image.Image, crop_box: tuple[int, int, int, int], dst_w: int, dst_h: int, radius: int = 22) -> Image.Image:
    c = ImageOps.fit(src_img.crop(crop_box), (dst_w, dst_h), Image.Resampling.LANCZOS).convert("RGBA")
    mask = Image.new("L", (dst_w, dst_h), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, dst_w - 1, dst_h - 1), radius=radius, fill=255)
    c.putalpha(mask)
    return c


def compose_board(
    front_aligned: Image.Image,
    front_src: Image.Image,
    back_src: Image.Image,
    swatches: list[str],
    piece_img: Image.Image | None = None,
    macro_src: Image.Image | None = None,
    craft_src: Image.Image | None = None,
) -> Image.Image:
    board = Image.new("RGBA", (1280, 960), (0, 0, 0, 0))

    left_im = piece_img if piece_img is not None else front_aligned
    lx0, ly0, lx1, ly1 = alpha_bbox(left_im)
    sil = left_im.crop((lx0, ly0, lx1, ly1))
    target_h = 840
    sw = int(round(sil.width * (target_h / sil.height)))
    if sw > 520:
        scale = 520 / float(sw)
        sw = 520
        target_h = int(round(target_h * scale))
    sil_r = sil.resize((sw, target_h), Image.Resampling.LANCZOS)
    board.alpha_composite(sil_r, (285 - sw // 2, (960 - target_h) // 2))

    if macro_src is not None:
        mw, mh = macro_src.size
        macro_card = rounded_card(macro_src, (0, 0, mw, mh), 560, 310)
    else:
        fw, fh = front_src.size
        macro_card = rounded_card(front_src, (int(fw * 0.37), int(fh * 0.43), int(fw * 0.62), int(fh * 0.56)), 560, 310)
    board.alpha_composite(macro_card, (630, 72))

    if craft_src is not None:
        cw, ch = craft_src.size
        craft_card = rounded_card(craft_src, (0, 0, cw, ch), 560, 310)
    else:
        bw, bh = back_src.size
        craft_card = rounded_card(back_src, (int(bw * 0.36), int(bh * 0.21), int(bw * 0.64), int(bh * 0.35)), 560, 310)
    board.alpha_composite(craft_card, (630, 412))

    pill_w, pill_h = 560, 128
    pill = Image.new("RGBA", (pill_w, pill_h), (0, 0, 0, 0))
    pd = ImageDraw.Draw(pill)
    pd.rounded_rectangle((0, 0, pill_w - 1, pill_h - 1), radius=24, fill=(238, 234, 226, 232))
    n = len(swatches)
    step = (pill_w - 152) / max(1, n - 1) if n > 1 else 0
    for idx, hx in enumerate(swatches[:5]):
        clean = hx.strip().lstrip("#")
        rgb = tuple(int(clean[i : i + 2], 16) for i in (0, 2, 4))
        cx = int(round(76 + idx * step))
        cy = pill_h // 2
        r = 28
        pd.ellipse((cx - r - 2, cy - r - 2, cx + r + 2, cy + r + 2), fill=(255, 255, 255, 210))
        pd.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(*rgb, 255))
    board.alpha_composite(pill, (630, 754))
    return board


def read_image(path: Path, mode: str) -> Image.Image:
    with Image.open(path) as image:
        return ImageOps.exif_transpose(image).convert(mode)


def parse_colors(value: str, *, count: int | None = None) -> list[str]:
    colors = [part.strip() for part in value.split(",")]
    colors = [color if color.startswith("#") else f"#{color}" for color in colors]
    if not 1 <= len(colors) <= 5 or any(not re.fullmatch(r"#[0-9a-fA-F]{6}", color) for color in colors):
        raise ValueError("颜色必须是 1 到 5 个完整的六位十六进制颜色，以逗号分隔")
    if count is not None and len(colors) != count:
        raise ValueError(f"tints 必须恰好包含 {count} 个颜色")
    return colors


def commit_files(replacements: list[tuple[Path, Path]], staging: Path) -> None:
    """Stage everything first, replace the catalog last, and roll back ordinary I/O failures."""
    backups = staging / "backups"
    backups.mkdir()
    originals: dict[Path, Path | None] = {}
    for index, (_, destination) in enumerate(replacements):
        backup = backups / str(index)
        if destination.exists():
            shutil.copy2(destination, backup)
            originals[destination] = backup
        else:
            originals[destination] = None
    committed: list[Path] = []
    try:
        for source, destination in replacements:
            os.replace(source, destination)
            committed.append(destination)
    except OSError:
        for destination in reversed(committed):
            backup = originals[destination]
            if backup is None:
                destination.unlink(missing_ok=True)
            else:
                os.replace(backup, destination)
        raise


def import_look(args: argparse.Namespace, swatches: list[str], tints: list[str]) -> list[Path]:
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8")) if CATALOG_PATH.exists() else {"version": 2, "collections": []}
    if not isinstance(catalog, dict) or not isinstance(catalog.get("collections"), list):
        raise ValueError("现有服装目录格式无效")
    collections = catalog["collections"]
    if any(not isinstance(col, dict) or not isinstance(col.get("id"), str) for col in collections):
        raise ValueError("现有服装目录条目无效")
    if len({col["id"] for col in collections}) != len(collections):
        raise ValueError("现有服装目录包含重复 ID")
    existing = next((col for col in collections if col["id"] == args.id), None)
    series = catalog.get("series", [])
    series_id = args.series or (existing or {}).get("series")
    if (series or series_id) and not any(item["id"] == series_id for item in series):
        raise ValueError("请选择目录中已有的系列 ID（--series）")
    existing_board = None
    board_step = None
    if existing:
        board_step = next((step for step in existing.get("steps", []) if step.get("id") == "board"), None)
        if board_step:
            candidate = (ROOT / board_step["url"]).resolve()
            if candidate.is_relative_to(SHOWROOM_DIR.resolve()) and candidate.is_file():
                existing_board = candidate
    custom_details = any((args.piece, args.macro, args.craft))
    preserve_board = args.keep_board or (existing_board is not None and not args.rebuild_board and not args.board and not custom_details)
    if args.keep_board and not existing_board:
        raise ValueError("--keep-board 需要该服装已有工艺展板")

    ref = read_image(TEMPLATE_PATH, "RGBA")
    alpha_bbox(ref)
    front_out = SHOWROOM_DIR / f"{args.id}-front.webp"
    back_out = SHOWROOM_DIR / f"{args.id}-back.webp"
    board_out = existing_board if preserve_board else SHOWROOM_DIR / f"{args.id}-board.webp"
    with tempfile.TemporaryDirectory(prefix=".look-", dir=SHOWROOM_DIR) as td:
        staging = Path(td)
        front = align_to_template(matte_image(args.front, staging), ref)
        back = align_to_template(matte_image(args.back, staging), ref)
        replacements: list[tuple[Path, Path]] = []
        for image, destination in ((front, front_out), (back, back_out)):
            staged = staging / destination.name
            image.save(staged, "WEBP", quality=90, method=6)
            replacements.append((staged, destination))
        if not preserve_board:
            if args.board:
                board = read_image(args.board, "RGBA")
                alpha_bbox(board)
            else:
                board = compose_board(
                    front,
                    read_image(args.front, "RGB"),
                    read_image(args.back, "RGB"),
                    swatches,
                    piece_img=matte_image(args.piece, staging) if args.piece else None,
                    macro_src=read_image(args.macro, "RGB") if args.macro else None,
                    craft_src=read_image(args.craft, "RGB") if args.craft else None,
                )
            staged_board = staging / board_out.name
            board.save(staged_board, "WEBP", quality=90, method=6)
            replacements.append((staged_board, board_out))
        board_view = {
            "id": "board",
            "url": "./" + board_out.resolve().relative_to(ROOT.resolve()).as_posix(),
            "worldH": 1.24,
            "offsetY": -0.02,
        }
        if preserve_board and board_step:
            for key in ("clearRects", "fringeRect"):
                if key in board_step:
                    board_view[key] = board_step[key]
        entry = {
            "id": args.id, "en": args.en.strip(), "zh": args.zh.strip(),
            "accent": swatches[-1], "swatches": swatches, "tints": tints,
            "steps": [
                {"id": "front", "url": f"./assets/showroom/{front_out.name}", "worldH": 1.46, "offsetY": -0.04},
                {"id": "back", "url": f"./assets/showroom/{back_out.name}", "worldH": 1.46, "offsetY": -0.04},
                board_view,
            ],
        }
        if series_id:
            entry["series"] = series_id
        if existing:
            for key in ("railLabel", "subtitle"):
                if key in existing:
                    entry[key] = existing[key]
        if existing:
            collections[collections.index(existing)] = entry
        else:
            collections.append(entry)
        catalog["version"] = 2
        staged_catalog = staging / "showroom-catalog.json"
        staged_catalog.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        replacements.append((staged_catalog, CATALOG_PATH))
        commit_files(replacements, staging)
    return [front_out, back_out, board_out]


def main() -> None:
    parser = argparse.ArgumentParser(description="新增或替换 FLEETING WORLD 服装")
    parser.add_argument("--id", required=True, help="小写字母、数字和单个连字符组成的唯一 ID")
    parser.add_argument("--en", required=True, help="英文名称")
    parser.add_argument("--zh", required=True, help="中文名称")
    parser.add_argument("--series", help="目录中已有的系列 ID，更新时默认沿用原系列")
    parser.add_argument("--front", required=True, type=Path, help="正面全身图")
    parser.add_argument("--back", required=True, type=Path, help="背面全身图")
    parser.add_argument("--swatches", required=True, help="1 到 5 个六位十六进制颜色，逗号分隔")
    parser.add_argument("--tints", help="恰好 3 个粒子颜色，逗号分隔；默认从色卡提取")
    parser.add_argument("--piece", type=Path, help="独立单品图")
    parser.add_argument("--macro", type=Path, help="面料特写")
    parser.add_argument("--craft", type=Path, help="工艺特写")
    board_group = parser.add_mutually_exclusive_group()
    board_group.add_argument("--board", type=Path, help="直接使用已完成的工艺展板")
    board_group.add_argument("--keep-board", action="store_true", help="保留该服装现有工艺展板")
    board_group.add_argument("--rebuild-board", action="store_true", help="重新生成工艺展板，覆盖旧版")
    args = parser.parse_args()
    try:
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", args.id):
            raise ValueError("id 只能包含小写字母、数字和单个连字符，不能是路径")
        if not args.en.strip() or not args.zh.strip():
            raise ValueError("服装名称不能为空")
        if (args.keep_board or args.board) and any((args.piece, args.macro, args.craft)):
            raise ValueError("保留或直接提供展板时，不应同时提供展板生成素材")
        swatches = parse_colors(args.swatches)
        tints = parse_colors(args.tints, count=3) if args.tints else [swatches[-1], swatches[len(swatches) // 2], swatches[0]]
        for source in (args.front, args.back, args.piece, args.macro, args.craft, args.board, TEMPLATE_PATH):
            if source is not None:
                with Image.open(source) as image:
                    image.verify()
        SHOWROOM_DIR.mkdir(parents=True, exist_ok=True)
        # Prevent two local import processes from losing one another's catalog update.
        with (ROOT / ".catalog-import.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise ValueError("另一个素材导入正在执行，请稍后重试") from error
            outputs = import_look(args, swatches, tints)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    print(f"已更新 {args.en.strip()} ({args.id})")
    for output in outputs:
        print(f"  {output.name}: {output.stat().st_size / 1024:.0f} KB")
    print(f"  已更新 {CATALOG_PATH.name}")


if __name__ == "__main__":
    main()
