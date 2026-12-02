- Mapped Installations show each site's OpenStreetMap name in the interface
  language where detailed OpenStreetMap queries are available: the name in
  that language, else the mapped name when it is written in the interface
  language's script, else the English name, else the name as mapped. Map
  labels, Cockpit, Contacts and the Context card use it, and switching
  language relabels loaded sites without a refetch. The Context card adds an
  Original name row when the mapped name differs. Voice and analyst answers
  use the English name when one is mapped (Denis Groshev, @ZloyS, #2099).
