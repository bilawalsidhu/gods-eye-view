- Air quality fixes. The Weather card's index and pollutant tiles have their
  own styles again, two to a row, instead of plain white buttons. A view that
  fails is first asked again after 5 seconds, backing off to a minute and
  never before the time the server gives, where it used to wait for the next
  minute's update; a refresh no longer cancels the same view's request in
  flight. STALE now shows only when the newest hourly mean ended more than
  three and a half hours ago, as hourly means arrive up to two hours late. A station that
  measures PM2.5 or PM10 but has no usable particle value is shown unrated
  instead of "Good" or "Moderate" on its gases alone (a Delhi station read 25
  "Good" on NO2 where its PM2.5 gives 168); gases reading above 100 still rate
  it. India CPCB's NO2, SO2 and CO, which OpenAQ labels ppb, are read in their
  real units (µg/m³, and mg/m³ for CO): CO read about 1,000 times too low, NO2
  and SO2 1.9 and 2.6 times too high (Denis Groshev, @ZloyS, #2023).
