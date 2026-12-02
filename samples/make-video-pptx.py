# 產生 samples/video-test.pptx（需 python-pptx 與 ffmpeg）
#   第 1 頁：文字
#   第 2 頁：隱藏投影片（內含影片，不應出現）
#   第 3 頁：一支內嵌影片，放在右下
#   第 4 頁：兩支內嵌影片
#   第 5 頁：線上影片（YouTube，外部連結）
import subprocess
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.opc.constants import RELATIONSHIP_TYPE as RT

here = Path(__file__).parent
mp4, poster = here / "test-clip.mp4", here / "test-poster.png"
if not mp4.exists():
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=8:size=640x360:rate=30",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=8", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(mp4)], check=True)
if not poster.exists():
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(mp4), "-frames:v", "1", str(poster)], check=True)

prs = Presentation()
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
blank = prs.slide_layouts[6]

def slide(title):
    s = prs.slides.add_slide(blank)
    tb = s.shapes.add_textbox(Inches(0.5), Inches(0.3), Inches(12), Inches(1))
    tb.text_frame.text = title
    tb.text_frame.paragraphs[0].runs[0].font.size = Pt(36)
    return s

def movie(s, x, y, w, h):
    s.shapes.add_movie(str(mp4), Inches(x), Inches(y), Inches(w), Inches(h),
                       poster_frame_image=str(poster), mime_type="video/mp4")

slide("第 1 頁：沒有影片")
s = slide("隱藏投影片（不應出現）")
movie(s, 1, 2, 4, 2.25)
s._element.set("show", "0")
s = slide("第 2 頁：右下一支影片（x≈0.55 y≈0.5 w≈0.4 h≈0.42）")
movie(s, 7.333, 3.75, 5.333, 3)
s = slide("第 3 頁：兩支影片")
movie(s, 0.5, 2, 6, 3.375)
movie(s, 7, 4, 5.5, 3.09)

# 線上影片：PowerPoint 的格式是 <a:videoFile r:link> 指向 TargetMode="External" 的網址
s = slide("第 4 頁：線上影片（YouTube）")
pic = s.shapes.add_picture(str(poster), Inches(2.5), Inches(1.5), Inches(8), Inches(4.5))
rid = s.part.relate_to("https://www.youtube.com/watch?v=aqz-KE-bpKQ", RT.VIDEO, is_external=True)
nvPr = pic._element.nvPicPr.nvPr
vf = nvPr.makeelement("{http://schemas.openxmlformats.org/drawingml/2006/main}videoFile",
                      {"{http://schemas.openxmlformats.org/officeDocument/2006/relationships}link": rid})
nvPr.insert(0, vf)

out = here / "video-test.pptx"
prs.save(out)
print("wrote", out)
