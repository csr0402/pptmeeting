# 產生 samples/transition-test.pptx：每頁不同轉場（含 mc:AlternateContent 包的 p14 新式轉場）
# 用法：python samples/make-transition-pptx.py
from pathlib import Path
from lxml import etree
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor

P = "http://schemas.openxmlformats.org/presentationml/2006/main"
MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"
P14 = "http://schemas.microsoft.com/office/powerpoint/2010/main"

# (標題, 轉場 XML)。PowerPoint 2010 之後的新式轉場會包在 mc:AlternateContent 裡，Fallback 是舊式轉場
SLIDES = [
    ("第 1 頁：無轉場", None),
    ("第 2 頁：淡化 fade", f'<p:transition xmlns:p="{P}" spd="med"><p:fade/></p:transition>'),
    ("第 3 頁：推入 push（由下往上）", f'<p:transition xmlns:p="{P}" xmlns:p14="{P14}" p14:dur="800"><p:push dir="u"/></p:transition>'),
    ("第 4 頁：擦去 wipe（往右）", f'<p:transition xmlns:p="{P}" spd="slow"><p:wipe dir="r"/></p:transition>'),
    ("第 5 頁：覆蓋 cover（往左下）", f'<p:transition xmlns:p="{P}"><p:cover dir="ld"/></p:transition>'),
    ("第 6 頁：揭開 pull（往右）", f'<p:transition xmlns:p="{P}"><p:pull dir="r"/></p:transition>'),
    ("第 7 頁：分割 split（垂直、向外）", f'<p:transition xmlns:p="{P}"><p:split orient="vert" dir="out"/></p:transition>'),
    ("第 8 頁：縮放 zoom", f'<p:transition xmlns:p="{P}"><p:zoom/></p:transition>'),
    ("第 9 頁：切換 cut", f'<p:transition xmlns:p="{P}"><p:cut/></p:transition>'),
    ("第 10 頁：漩渦 vortex（p14，不支援 → 淡入）",
     f'<mc:AlternateContent xmlns:mc="{MC}" xmlns:p="{P}" xmlns:p14="{P14}">'
     f'<mc:Choice Requires="p14"><p:transition spd="slow" p14:dur="3000"><p14:vortex dir="r"/></p:transition></mc:Choice>'
     f'<mc:Fallback><p:transition spd="slow"><p:fade/></p:transition></mc:Fallback></mc:AlternateContent>'),
    ("第 11 頁：p14 包住的 push（左）",
     f'<mc:AlternateContent xmlns:mc="{MC}" xmlns:p="{P}" xmlns:p14="{P14}">'
     f'<mc:Choice Requires="p14"><p:transition p14:dur="1200"><p:push dir="l"/></p:transition></mc:Choice>'
     f'<mc:Fallback><p:transition><p:push dir="l"/></p:transition></mc:Fallback></mc:AlternateContent>'),
]

prs = Presentation()
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
for i, (title, xml) in enumerate(SLIDES):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    bg = s.background.fill
    bg.solid()
    bg.fore_color.rgb = RGBColor(*[(60, 120, 200), (220, 120, 60), (80, 170, 90)][i % 3])  # 三色輪替，轉場才看得出來
    tb = s.shapes.add_textbox(Inches(0.8), Inches(3), Inches(11.5), Inches(1.5))
    tb.text_frame.text = title
    tb.text_frame.paragraphs[0].runs[0].font.size = Pt(44)
    if xml:
        s._element.append(etree.fromstring(xml))  # 位置：clrMapOvr 之後（本頁沒有 timing）

out = Path(__file__).with_name("transition-test.pptx")
prs.save(out)
print("wrote", out)
