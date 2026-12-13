FlottaMaster Pro
Fleet logbook platform: driver terminal (company code + PIN, 5-step shift start/close) and manager dashboard (logbook, drivers, vehicles, change log, CSV export, printing). Hungarian / English.

Live site: https://mainashemg.github.io/flottamaster/

Files
File	Purpose
index.html	Page layout (screens, buttons, forms)
style.css	Styling and print layout
i18n.js	All Hungarian and English text
app.js	App logic and connection to Supabase
sql/	Database scripts – see sql/README.md
Technology
Hosting: GitHub Pages
Database and logins: Supabase
Odometer reading from photos: Tesseract.js
Notes
The Supabase publishable key in app.js is meant to be public. Never add the secret key.
To change a text, edit it in both the hu and en lists in i18n.js.
