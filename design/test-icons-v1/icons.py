"""Generate ready-to-copy Android res folders: python3 icons.py OUTPUT_DIR."""
import sys
from pathlib import Path
from xml.etree import ElementTree

ICONS = [
  [
    "AsaYomi",
    "A",
    "#963900",
    "M2 21 L9 3 H15 L22 21 H17 L15.5 17 H8.5 L7 21 Z M10 13 H14 L12 7 Z"
  ],
  [
    "WalkHeading",
    "方向矢印",
    "#164AB0",
    "M12 1 L22 22 L12 17 L2 22 Z"
  ],
  [
    "ContextReader",
    "C",
    "#005D62",
    "M21 5 L17 9 C12 4 7 8 7 12 C7 17 12 20 17 15 L21 19 C13 28 1 21 1 12 C1 2 14 -2 21 5 Z"
  ],
  [
    "TapReader",
    "指",
    "#7A304E",
    "M8 13 V4 Q8 1 10 1 Q12 1 12 4 V10 L18 11 Q22 12 21 16 L19 22 H9 L3 15 Q2 12 5 12 Z"
  ],
  [
    "ItemFinder",
    "虫眼鏡",
    "#005482",
    "M10 1 A9 9 0 1 0 15 17 L21 23 L24 20 L18 14 A9 9 0 0 0 10 1 Z M10 5 A5 5 0 1 1 10 15 A5 5 0 0 1 10 5 Z"
  ],
  [
    "ThreadDeck",
    "T",
    "#463D89",
    "M2 3 H22 V8 H15 V22 H9 V8 H2 Z"
  ],
  [
    "BoxNote",
    "箱",
    "#834419",
    "M2 6 L12 1 L22 6 L12 11 Z M2 9 L10.5 13 V23 L2 18 Z M13.5 13 L22 9 V18 L13.5 23 Z"
  ],
  [
    "QueryRelay",
    "Q",
    "#56348A",
    "M12 1 A10 10 0 1 0 16 20 L20 24 L24 20 L20 16 A10 10 0 0 0 12 1 Z M12 6 A5 5 0 1 1 12 16 A5 5 0 1 1 12 6 Z"
  ],
  [
    "Gateway",
    "門",
    "#006838",
    "M2 22 V2 H22 V22 H17 V7 H7 V22 Z"
  ],
  [
    "MelodyVault",
    "音符",
    "#8B2258",
    "M9 4 L22 1 V16 C22 21 14 23 14 18 C14 15 17 14 19 14 V7 L12 9 V19 C12 24 3 25 3 21 C3 17 6 16 9 16 Z"
  ],
  [
    "KanjiGuide",
    "K",
    "#70351D",
    "M3 2 H8 V10 L16 2 H23 L13 12 L23 22 H16 L8 14 V22 H3 Z"
  ],
  [
    "Reunion",
    "人影",
    "#344C83",
    "M12 1 A5 5 0 1 1 12 11 A5 5 0 1 1 12 1 Z M2 22 Q2 13 12 13 Q22 13 22 22 Z"
  ],
  [
    "FinderTag",
    "タグ",
    "#64520C",
    "M1 2 H12 L23 13 L13 23 L1 11 Z M7 5 A2 2 0 1 0 7 9 A2 2 0 1 0 7 5 Z"
  ],
  [
    "Manager",
    "三本スライダー",
    "#42474D",
    "M2 3 H6 V1 H10 V3 H22 V6 H10 V8 H6 V6 H2 Z M2 11 H15 V9 H19 V11 H22 V14 H19 V16 H15 V14 H2 Z M2 19 H6 V17 H10 V19 H22 V22 H10 V24 H6 V22 H2 Z"
  ],
  [
    "DeviceLab",
    "フラスコ",
    "#315652",
    "M8 1 H16 V4 H15 V10 L22 20 Q23 23 20 23 H4 Q1 23 2 20 L9 10 V4 H8 Z M11 12 L8 17 H16 L13 12 V4 H11 Z"
  ],
  ["PaperDesk","折り返し付き書類","#294F70","M4 1 H14 L21 8 V23 H4 Z M13 4 V9 H18 Z M7 13 V15 H18 V13 Z M7 18 V20 H15 V18 Z"],
  ["AvatarProbe", "顔の吹き出し", "#842F60", "M2 3 H22 V18 H12 L5 23 V18 H2 Z M6 8 V12 H9 V8 Z M15 8 V12 H18 V8 Z"]
]

def vector(color, path, launcher=False):
    background = '<path android:fillColor="BACKGROUND" android:pathData="M0,0 H32 V32 H0 Z"/>'.replace("BACKGROUND",color) if launcher else ''
    offset = 4 if launcher else 0
    size = 32 if launcher else 24
    return f'<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="{size}dp" android:height="{size}dp" android:viewportWidth="{size}" android:viewportHeight="{size}">{background}<group android:translateX="{offset}" android:translateY="{offset}"><path android:fillType="evenOdd" android:fillColor="#FFFFFF" android:pathData="{path}"/></group></vector>'

def generate(output):
    for app, label, color, path in ICONS:
        resources = {"drawable/kuranoe_test_service.xml": vector(color,path), "drawable/kuranoe_test_launcher.xml": vector(color,path,True)}
        for filename, xml in resources.items():
            ElementTree.fromstring(xml)
            target = output / app / "res" / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(xml + "\n", encoding="utf-8")

if __name__ == "__main__":
    generate(Path(sys.argv[1]))
