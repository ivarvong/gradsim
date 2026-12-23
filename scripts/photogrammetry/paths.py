# Where the photographs are (not in the repository: docs/sr71-photogrammetry.md says why and where each came from) and where pictures go.
import os
HERE=os.path.dirname(os.path.abspath(__file__));REPO=os.path.dirname(os.path.dirname(HERE))
PHOTOS=os.environ.get('SR71_PHOTOS',os.path.join(HERE,'photos'));OUT=os.environ.get('OUT','/tmp')
