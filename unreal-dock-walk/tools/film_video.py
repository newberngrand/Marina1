"""Joins the filmed frames into one video with soft cuts and a title:  python film_video.py <Film folder>   (needs ffmpeg)
Makes  marina-flythrough.mp4 (full quality, to keep),  marina-flythrough-web.mp4 (small, for a website)  and a still for the web page."""
import glob, os, re, subprocess, sys
D = os.path.abspath(sys.argv[1]); FPS, CUT = 30, 0.8; os.chdir(D)
frames = {}
for f in glob.glob('golden/*.png') + glob.glob('dusk/*.png'):
    frames.setdefault((os.path.dirname(f), re.match(r'(.+)_\d+\.png$', os.path.basename(f)).group(1)), []).append(f)
shots = sorted(frames, key=lambda k: k[1])
if not shots: sys.exit('No frames found. Run build_marina.ps1 -Only film first.')
args, graph, last, t = [], [], '[v0]', 0.0
for i, (d, s) in enumerate(shots):
    n = len(frames[d, s]); have = {int(f[-9:-4]) for f in frames[d, s]}
    if have != set(range(n)): sys.exit('%s has missing frames, so film it again.' % s)
    args += ['-framerate', str(FPS), '-i', '%s/%s_%%05d.png' % (d, s)]; graph.append('[%d]scale=1920:1080:flags=lanczos,setsar=1,format=yuv444p[v%d]' % (i, i))
    if i: t -= CUT; graph.append('%s[v%d]xfade=transition=fade:duration=%g:offset=%.4f[x%d]' % (last, i, CUT, t, i)); last = '[x%d]' % i
    t += n / FPS
font = 'C\\:/Windows/Fonts/georgia.ttf'
show = "alpha='clip(min((t-1.2)/1.2,(6.8-t)/1.2),0,1)'"
text = lambda words, size, y: "drawtext=fontfile='%s':text='%s':fontsize=%d:fontcolor=white:shadowcolor=black@0.45:shadowx=2:shadowy=2:x=(w-tw)/2:y=%d:%s" % (font, words, size, y, show)
graph.append('%s%s,%s,fade=t=in:d=1,fade=t=out:st=%.3f:d=1.5,format=yuv420p,split[a][b]' % (last, text('New Bern Grand Marina', 88, 90), text('New Bern, North Carolina', 40, 200), t - 1.5))
color = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', '+faststart', '-an']
subprocess.run(['ffmpeg', '-v', 'error', '-y'] + args + ['-filter_complex', ';'.join(graph),
    '-map', '[a]', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16'] + color + ['marina-flythrough.mp4',
    '-map', '[b]', '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-maxrate', '4M', '-bufsize', '8M'] + color + ['marina-flythrough-web.mp4'], check=True)
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', '4', '-i', 'marina-flythrough.mp4', '-frames:v', '1', '-q:v', '3', 'marina-flythrough.jpg'], check=True)
for f in ('marina-flythrough.mp4', 'marina-flythrough-web.mp4', 'marina-flythrough.jpg'): print('%s  %.1f MB' % (os.path.join(D, f), os.path.getsize(f) / 1e6))
print('%.1f seconds' % t)
