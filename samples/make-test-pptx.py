# 產生 samples/chinese-30.pptx：30 頁、多種中文字型、第 5 頁設為隱藏
# 用法：pip install python-pptx && python samples/make-test-pptx.py
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches, Pt

FONTS = ["微軟正黑體", "新細明體", "標楷體", "Noto Sans TC", "思源黑體（未安裝，測試替代字型）"]

prs = Presentation()
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)  # 16:9
blank = prs.slide_layouts[6]
for i in range(1, 31):
    s = prs.slides.add_slide(blank)
    box = s.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(11.5), Inches(6))
    tf = box.text_frame
    tf.text = f"第 {i} 頁：手勢操控簡報測試"
    tf.paragraphs[0].runs[0].font.size = Pt(48)
    for name in FONTS:
        p = tf.add_paragraph()
        r = p.add_run()
        r.text = f"{name}：影像處理期末專題，繁體中文顯示測試 ABC 123"
        r.font.size = Pt(24)
        r.font.name = name.split("（")[0]
        # 東亞字型要另外設在 a:ea，否則 PowerPoint/LibreOffice 會忽略
        rPr = r._r.get_or_add_rPr()
        ea = rPr.makeelement("{http://schemas.openxmlformats.org/drawingml/2006/main}ea", {"typeface": r.font.name})
        rPr.append(ea)
    if i == 5:
        s._element.set("show", "0")
        tf.add_paragraph().add_run().text = "（這頁是隱藏投影片，不應出現在 PDF）"

out = Path(__file__).with_name("chinese-30.pptx")
prs.save(out)
print("wrote", out)
