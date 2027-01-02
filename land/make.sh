#!/usr/bin/env bash
# The land of the route from coast to coast, made from its public sources (docs/country.md "What is drawn"): every square in land/cells.json,
# into <work>/land. The same files come out every time: their names are their contents, and land/check.mjs holds them to the index and the
# list in web/world/country/. About an hour on four processors; python packages: land/requirements.txt.
#   bash land/make.sh <work>          JOBS=4
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(dirname "$here"); mkdir -p "$1/states" "$1/land"; work=$(cd "$1" && pwd); cells="$here/cells.json"; jobs=${JOBS:-4}
# In this order: a road on a border is written as often as there are states that have it, one after the other.
states="California Connecticut Illinois Indiana Iowa Nebraska Nevada New_Jersey New_York Ohio Pennsylvania Utah Wyoming"
for s in $states; do
  z="$work/states/TRAN_${s}_State_Shape.zip"
  [ -f "$z" ] || { curl -fsSL --retry 5 -o "$z.part" "https://prd-tnm.s3.amazonaws.com/StagedProducts/Tran/Shape/TRAN_${s}_State_Shape.zip" && mv "$z.part" "$z"; }
done
cd "$repo"
python3 -I bake/country_roads.py "$work/roads" --cells "$cells" --states $(for s in $states; do echo "$work/states/TRAN_${s}_State_Shape.zip"; done) | tail -1
python3 -I bake/country_cover.py "$work/cover" --cells "$cells" | tail -1
python3 -I bake/country.py tiles "$work/tiles" --cells "$cells" --jobs "$jobs"
python3 -I bake/country_colour.py "$work/pictures" --cells "$cells" --pick 2022 2023 2024 --jobs "$jobs" | tail -1
python3 -I bake/country.py publish "$work/tiles" "$work/land" --cells "$cells"
python3 -I bake/country_picture.py "$work/land" --pictures "$work/pictures" --cover "$work/cover" --roads "$work/roads"
rm "$work"/land/picture-*.json      # the page's own list is web/world/country/picture-<sum>.json: this one with the squares around HPN
