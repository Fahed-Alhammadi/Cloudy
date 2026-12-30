#!/bin/sh
# Makes PNG pictures smaller, in place: 256 colours chosen per picture. The soft colours behind the apps make them four times
# larger than needed. Uses vips from Cloudy's own image, so nothing has to be installed (needs Docker; DOCKER_HOST works too).
#   tests/screenshots/slim.sh docs/assets/*.png screenshots/web/app/*.png
# Look at the result: a picture that is already small enough, or with real photos, is better left as it is.
set -eu
IMAGE=${CLOUDY_IMAGE:-ghcr.io/fahed-alhammadi/cloudy:latest}
for f in "$@"; do
  docker run --rm -i --network none --entrypoint sh "$IMAGE" -c \
    'cat > /tmp/in.png && vips pngsave /tmp/in.png /tmp/out.png --palette --Q 100 --dither 1 --effort 10 --strip && cat /tmp/out.png' < "$f" > "$f.slim"
  if [ -s "$f.slim" ] && [ "$(wc -c < "$f.slim")" -lt "$(wc -c < "$f")" ]; then mv "$f.slim" "$f"; else rm -f "$f.slim"; fi
  echo "$(($(wc -c < "$f") / 1000)) KB  $f"
done
