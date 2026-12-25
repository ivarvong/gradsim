# The picture of New York, and the checks that judge it

On 24 December 2026 the sky page's New York passed every check and did not look like New York: the checks asked where five landmarks stood and never looked at a
finished picture. `tools/city/judge.py` looks at pictures, and measures them the way it measures real photographs.

## How it works

- **The same views.** Each view in `tools/city/views.json` is the place, direction and field of one real photograph, solved from the towers in it (median error 1 to 5
  pixels in most). `shoot.mjs` draws them with the page's own renderer in node, on a software GPU.
- **What each pixel looks at.** `cast.py` casts a ray for every pixel into the 2017 lidar (half-metre points, NOAA): sky, street, water, roof, tree or wall, and how far
  off. So a street is judged as a street in the photograph and in our picture, whatever our city has put there.
- **The photographs are not in the repository** (most are share-alike). `refs/<id>.npz` holds what the judge needs: that map, and the photograph's edges as direction
  counts over 8 pixel cells. One more reference is private and stays outside.
- **Six more photographs were held back** and not looked at until the 23 views passed. What they showed then: Central Park's trees too dark and its ponds too blue (fixed since, so they are held back
  no longer), and that "wrong buildings" counted the planting and old piles at the photographer's feet (it no longer does). Of the six, five pass now. The sixth, dusk from the old
  pilings of Pier 1, still agrees too little with its photograph (0.05 where 0.16 is asked): its skyline lines up, its four-second exposure lights other windows than ours.

## The faults

| Fault | Measured as | Day | Dusk | Night |
|---|---|---|---|---|
| black streets | lightness of the streets over the walls' | at least 0.42 | at least 0.42 |  |
| blue streets | how much bluer the streets are than the walls (CIE b*) | at least -3.63 | at least -3.63 |  |
| blue roofs | the same for roofs | at least -6.26 | at least -6.26 |  |
| bare streets | share of the near streets with nothing on them (contrast under 3 % over 9 pixels) | at most 0.10 | at most 0.10 | at most 0.10 |
| bare roofs | the same for roofs | at most 0.10 | at most 0.10 | at most 0.10 |
| no fine detail | contrast at 1 pixel over contrast at 8, near city | at least 0.69 | at least 0.69 | at least 0.65 |
| no air | lightness 9 to 22 km off less that of the near city | at least 2.68 | at least 2.68 |  |
| washed out | the darkest twentieth of the city within 6 km (CIE L*) | at most 17.32 | at most 17.32 | at most 17.41 |
| flat | how far apart its darkest and lightest twentieths are (L*) | at least 41.75 | at least 21.42 | at least 40.04 |
| dark towers | share of the walls lit 2.5 times the city's middle |  | at least 0.09 | at least 0.09 |
| windows everywhere | share of the wall that is lit |  |  | at most 0.27 |
| dark avenues | the streets' light over the walls' |  |  | at least 1.26 |
| blazing streets | share of the light in the brightest hundredth |  |  | at most 0.30 |
| one colour of lamp | how green the coolest lamps are (CIE a*, turned round) |  |  | at least -1.39 |
| horizon ablaze | bright lights beyond 9 km over those nearby |  |  | at most 2.58 |
| dead blocks | 32 pixel blocks with under a quarter of the mean light |  |  | at most 0.37 |
| wrong buildings | 40 pixel blocks of edge directions against the photograph's, over chance | at least 0.16 | at least 0.16 |  |

Every limit comes from the photographs (`limits.py`): the worst of them, with room of half their standard deviation. "wrong buildings" is the least alike of the pairs of
photographs taken from one place, one turned to the other's direction. "bare" is never under a tenth: CHOSEN, less is not a fault anyone sees.
Once the windows are lit (dusk, sun lower than 5 degrees down) which of them are is chance, and two photographs from one place agree less: those views have their own "wrong
buildings", 0.053. Streets count to 4 km only: farther off a street seen from a tower is a gap a pixel or two wide. From 30 m or lower over the water there are no streets or roofs to judge.
Judged by limits that never saw it, a photograph passes in 14 of 21 cases; the seven that stand out do so by little, and say how few photographs there are.
`selftest.py` puts each fault into each photograph: every photograph passes as it is, and 199 of 204 cases come out right.

What the judge can't say: whether it is beautiful, and whether one building is right. So every picture is also looked at beside its photograph.

Two viewers who were told nothing looked at twelve of the pictures on 25 December 2026. Both named every one as New York (95 % sure or more), and most of the towers; both saw at once that they were
computer-made, and gave 3 to 7 out of 10. What they named first was then mended (dusk water, black lower halves of glass towers, the far suburbs, black trees). What is still true of what they said:
windows at night are too alike, a few crowns are plain (3 World Trade Center, Bank of America Tower, One Vanderbilt), streets at noon are too tan, and the ground under a viewer's feet is blurred.

## What the photographs gave the picture

All of it holds only near the city and fades out within 12 km (`web/lab/hero/world/city.js` cityExposure).

- **The film.** Exposure, contrast, colour and balance for each height of the sun, fitted so that walls, streets and sky come out as light and as coloured as in the photographs.
- **Blue distance.** By day the far city falls from CIE b* 0 at 5 km to about -14 at 20 km in nine photographs; ours went white. `shaders/common.js` cityAir.
- **The rivers.** L* 35 to 53 by day in seven photographs, ours 5 to 18 darker. `world/water.js`.
- **The air by night.** The darkest tenth of Midtown's roofs is 0.007 of white in the photograph from the air and was 0.001 in ours: `world/city.js` SCATTER, the share of the lights' light that a few kilometres of air throw aside.
- **The Statue of Liberty.** Where she stands, faces and how high off the lidar, her outline off the photograph from the air; placing that photograph's camera on her torch and pedestal moved it 30 m closer and brought its walls' agreement from 0.05 to 0.12. `bake/liberty.py`.
- **Wall colours** of towers the lidar has no colour for, from the public photographs only.

## The photographs

| Id | Place | When | Light | Author | Licence |
|---|---|---|---|---|---|
| wtc-n-day-2026 | One World Observatory, One World Trade Center | 2026-04-17 15:56 (guess) | day | [Christian David (User:Espandero)](https://commons.wikimedia.org/wiki/File:Midtown_Manhattan_skyline_from_the_One_World_Observatory,_New_York_City.jpg) | CC BY-SA 4.0 |
| wtc-n-winter-2018 | One World Observatory, One World Trade Center | 2018-12-03 14:13 (exif) | day | [kallerna](https://commons.wikimedia.org/wiki/File:New_York_One_World_Observatory.jpg) | CC BY-SA 4.0 |
| wtc-e-day-2018 | One World Observatory, One World Trade Center | 2018-07-18 13:41 (exif) | day | [Kurt Kaiser](https://commons.wikimedia.org/wiki/File:One_World_Observatory_view_of_New_York_City_5.jpg) | CC0 |
| wtc-s-day-2020 | One World Observatory, One World Trade Center | 2020-01-14 11:06 (guess) | day | [Rickmouser45](https://commons.wikimedia.org/wiki/File:Liberty_Island_seen_from_One_World_Trade_Center_Skypod.jpg) | CC BY-SA 4.0 |
| wtc-w-day-2019 | One World Observatory, One World Trade Center | 2019-04-01 11:58 (guess) | day | [Ken Lund](https://commons.wikimedia.org/wiki/File:Looking_Towards_Jersey_City_and_Newark,_New_Jersey,_One_World_Observatory,_One_World_Trade_Center,_New_York,_New_York_(47526802491).jpg) | CC BY-SA 2.0 |
| wtc-n-dusk-2022 | One World Observatory, One World Trade Center | 2022-10-27 17:56 (exif) | dusk | [ThePhotoGraphIc](https://commons.wikimedia.org/wiki/File:New_York_City_at_Sunset-_seen_from_the_WTC.jpg) | CC BY-SA 4.0 |
| wtc-s-dusk-2023 | One World Observatory, One World Trade Center | 2023-07-16 20:41 (exif) | dusk | [Alfred Twu](https://commons.wikimedia.org/wiki/File:3_and_4_World_Trade_Center_at_night.jpg) | CC0 |
| wtc-s-harbour-2023 | One World Observatory, One World Trade Center | 2023-07-16 20:19 (exif) | dusk | [Alfred Twu](https://commons.wikimedia.org/wiki/File:Lower_Manhattan_looking_south_at_sunset.jpg) | CC0 |
| wtc-n-night-2015 | One World Observatory, One World Trade Center | 2015-06-22 (stated) | night | [smokeghost](https://www.flickr.com/photos/botosynthetic/19061760390/) | CC BY-NC-SA 2.0 |
| wtc-e-night-2015 | One World Observatory, One World Trade Center | 2015-06-22 (stated) | night | [smokeghost](https://www.flickr.com/photos/botosynthetic/19249357865/) | CC BY-NC-SA 2.0 |
| wtc-ne-night-2016 | One World Observatory, One World Trade Center | 2016-01-07 (stated) | night | [lkaloti](https://www.flickr.com/photos/lkaloti/24236328232/) | CC BY-NC-SA 2.0 |
| esb-e-day-2023 | Empire State Building, 86th-floor deck | 2023-10-01 15:08 (exif) | day | [Jakub Hałun](https://commons.wikimedia.org/wiki/File:View_from_Empire_State_Building,_New_York_City,_20231001_1508_1353.jpg) | CC BY 4.0 |
| esb-nw-day-2023 | Empire State Building, 86th-floor deck | 2023-10-01 15:12 (exif) | day | [Jakub Hałun](https://commons.wikimedia.org/wiki/File:View_from_Empire_State_Building,_New_York_City,_20231001_1512_1371.jpg) | CC BY 4.0 |
| esb-n-day-2023 | Empire State Building, 86th-floor deck | 2023-10-01 15:13 (exif) | day | [Jakub Hałun](https://commons.wikimedia.org/wiki/File:View_from_Empire_State_Building,_New_York_City,_20231001_1513_1375.jpg) | CC BY 4.0 |
| esb-n-dusk-2024 | Empire State Building, 86th-floor deck | 2024-05-21 20:47 (exif) | dusk | [颐园居](https://commons.wikimedia.org/wiki/File:Night_views_from_the_Empire_State_Building_20240521.jpg) | CC BY-SA 4.0 |
| esb-w-dusk-2024 | Empire State Building, 86th-floor deck | 2024-05-21 20:45 (exif) | dusk | [颐园居](https://commons.wikimedia.org/wiki/File:Views_from_the_Empire_State_Building_-_Sunset_20240521.jpg) | CC BY-SA 4.0 |
| esb-s-night-2024 | Empire State Building, 86th-floor deck | 2024-02-03 18:03 (exif) | night | [Gaolezhe](https://commons.wikimedia.org/wiki/File:New_York_City_Taken_on_Empire_State_Building_South.jpg) | CC BY 4.0 |
| air-gov-day-2023 | helicopter | 2023-09-20 18:36 (exif) | day | [Adam Schultz / The White House](https://commons.wikimedia.org/wiki/File:P20230920AS-1279_(53235061219).jpg) | Public domain (US federal government work, per Commons) |
| air-liberty-dusk-2018 | aircraft over the Upper Bay, south-west of Liberty Island | 2018-07-09 21:03 (guess) | dusk | [Sebastian Blume](https://commons.wikimedia.org/wiki/File:New_York_City_skyline_with_Statue_of_Liberty_at_dusk_aerial_2018.jpg) | CC BY-SA 4.0 |
| air-midtown-night-2023 | airliner window, west of Midtown over the Hudson | 2023-10-18 18:40 (exif) | night | [DiscoA340](https://commons.wikimedia.org/wiki/File:View_of_New_York_from_the_Air_(October_2023)_13.jpg) | CC BY-SA 4.0 |
| gnd-jerseycity-day-2026 | Jersey City waterfront, Exchange Place | 2026-04-20 17:10 (exif) | day | [Oleg Yunakov](https://commons.wikimedia.org/wiki/File:2026-04-20_-_NYC_Skyline_from_Hudson_River.jpg) | CC BY-SA 4.0 |
| gnd-brooklyn-dusk-2021 | Fulton Ferry Landing, Brooklyn | 2021-06-10 21:00 (exif) | dusk | [Axel Tschentscher](https://commons.wikimedia.org/wiki/File:Manhattan-Night-Skyline_2021-06-10_21-00.jpg) | CC BY-SA 4.0 |
| gnd-brooklyn-night-2018 | Manhattan Bridge south walkway, Brooklyn end | 2018-03-22 20:45 (exif) | night | [bikesharedude](https://commons.wikimedia.org/wiki/File:Lower_Manhattan_-_Flickr_id_27094037548.jpg) | Public domain (as marked on Commons) |
