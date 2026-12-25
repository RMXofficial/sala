#!/bin/sh
# Free footage from Mixkit (Mixkit Stock Video Free License: free for commercial and personal use, no attribution required).
# Used by the AI lab (/lab) to show how Sala counts drinks and free tables from video.
set -e
cd "$(dirname "$0")/../public/lab/videos"
for spec in "8710:bar-beer-tap" "4296:bar-team" "43968:bar-pouring" "4043:bar-busy" "4385:room-customers" "2597:terrace-street" "29050:room-empty" "43984:waiter-serving"; do
  id=${spec%%:*}; name=${spec#*:}
  [ -s "$name.mp4" ] || curl -fsSL "https://assets.mixkit.co/videos/$id/$id-720.mp4" -o "$name.mp4"
  echo "$name.mp4 $(du -h "$name.mp4" | cut -f1)"
done

# Pexels (Pexels License: free for commercial use, no attribution required). Fixed-camera café clips.
for spec in "6321254:hd_2048_1080_25fps:cafe-arch" "6828710:hd_1280_720_25fps:cafe-counter" "6828711:hd_1280_720_25fps:cafe-order" "6828728:hd_1280_720_25fps:cafe-laptop" "9406050:hd_1280_720_30fps:cafe-window"; do
  id=${spec%%:*}; rest=${spec#*:}; variant=${rest%%:*}; name=${rest#*:}
  [ -s "$name.mp4" ] || curl -fsSL -A "Mozilla/5.0" "https://videos.pexels.com/video-files/$id/$id-$variant.mp4" -o "$name.mp4"
  echo "$name.mp4 $(du -h "$name.mp4" | cut -f1)"
done

# Second Pexels set, used by edge/eval.js ("fresh").
fresh() { [ -s "$1.mp4" ] || curl -fsSL -A "Mozilla/5.0" "$2" -o "$1.mp4"; echo "$1.mp4 $(du -h "$1.mp4" | cut -f1)"; }
fresh fresh-doorway "https://www.pexels.com/download/video/34129373/?fps=30.0&h=720&w=1280"
fresh fresh-seniors "https://www.pexels.com/download/video/5709674/?fps=25.0&h=720&w=1280"
fresh fresh-couple "https://videos.pexels.com/video-files/6602069/6602069-hd_1920_1080_30fps.mp4"
fresh fresh-green "https://www.pexels.com/download/video/8156776/?fps=25.0&h=720&w=1280"
fresh fresh-wood "https://videos.pexels.com/video-files/28802381/12481768_3840_2160_50fps.mp4"
fresh fresh-sushi "https://videos.pexels.com/video-files/16478422/16478422-hd_1280_720_24fps.mp4"
fresh fresh-night "https://videos.pexels.com/video-files/31631562/13476222_3840_2160_25fps.mp4"
fresh fresh-blur "https://videos.pexels.com/video-files/852179/852179-hd_1280_720_30fps.mp4"
