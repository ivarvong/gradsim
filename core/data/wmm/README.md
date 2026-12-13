World Magnetic Model 2025 (NOAA NCEI and the British Geological Survey).

- `WMM2025.COF`: the model's Gauss coefficients, from
  https://www.ncei.noaa.gov/sites/default/files/2024-12/WMM2025COF.zip (file `WMM.COF`), unmodified.
- `WMM2025_TEST_VALUES.txt`: the 12 published test points, from
  https://www.ncei.noaa.gov/sites/default/files/2025-02/WMM2025_TEST_VALUES.txt, unmodified. They match Table 6,
  p. 27, of the WMM2025 Technical Report (doi:10.25923/prbc-s316).

The WMM is a work of the United States Government: "The WMM source code is in the public domain and not licensed or
under copyright" (NCEI WMM page). Notice under 17 U.S.C. 403: the coefficient and test-value files are U.S.
Government works and are not subject to copyright in the United States. `core/src/wmm.rs` evaluates the model from
the report's equations; it is original code and shares nothing with NOAA's software.
