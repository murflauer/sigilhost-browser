![SigilHost Browser](docs/cover-tk.png)

# SigilHost Browser

[Русский](README.md) | [English](README.en.md) | [فارسی (ایران)](README.fa.md) | **Türkmençe (Türkmenistan)** | [简体中文 (中国)](README.zh.md)

Chrome üçin mugt giňeltme bolup, ol brauzeriň traffigini siziň abunaňyz arkaly geçirýär. SigilHost abunalaryna we VLESS, VMess, Trojan hemde Shadowsocks serwerleri bolan islendik başga abunalara laýyk gelýär. Proksi diňe Chrome-yň içinde işleýär we Windows-yň sazlamalaryny üýtgetmeýär.

## Mümkinçilikler

- Bir düwme bilen birikdirmek we üzmek; giňeltmäniň nyşançasynda ýaşyl `ON` nyşany.
- Serwerleriň sanawy: bir wagtda 5 setir görünýär, galanlary aýlanyşdyrmak arkaly; salgylar we domenler bolmasa.
- Ähli serwerleriň pingi penjire açylanda awtomatik we bir wagtyň özünde barlanýar: 300 ms çenli ýaşyl, 600 ms çenli sary, ondan ýokary oranž, gyzyl «jogap ýok» (umumy çäk 10 sekunt).
- «Möhleti gutarýar» we «Trafik» plitkalary, profil ady we abunadan bildiriş.
- Serweri iş wagtynda çalyşmak we abunanyň her sagatda bir gezek awtomatik täzelenmesi.
- Abunany iki gezek tassyklaýyş bilen aýyrmak (3 sekunt).
- Sazlamalar: programma wersiýasy, Xray ýadrosy, dil (rus, iňlis, pars, türkmen, hytaý) we müşderiniň awtomatik täzelenmesi.
- Islendik `http://` ýa-da `https://` abuna salgylaryny goldaýar; shema görkezilmedik bolsa, `https://` goşular.
- Xray-yň JSON konfigurasiýalaryny (şol sanda SigilHost-yň v2rayNG üçin jogabyny) we `vless://`, `vmess://`, `trojan://`, `ss://` salgylarynyň sanawlaryny (base64 görnüşindäkileri hem) düşünýär.

## Gurnama

1. [`sigilhostbrowser.zip`](https://github.com/murflauer/sigilhost-browser/releases/latest) faýlyny ýükläp alyň we arhiwi amatly papka açyň.
2. Arhiwden açylan papkadan `install.cmd` faýlyny işlediň. Skript Chrome, Edge we Chromium üçin ýerli kömekçini hasaba alar.
3. `chrome://extensions` sahypasyny açyň we «Dörediji režimi» açyň.
4. «Arassalanmadyk giňeltmäni ýüklemek» düwmesine basyň we arhiwden açylan papkanyň içindäki `extension` papkasyny saýlaň.
5. Eger Chrome kömekçi gurulmazyndan öň açyk bolan bolsa, ony täzeden işlediň. Nyşançany Chrome panelindäki pazl nyşançasy arkaly berkidiň.

## Ulanyş

1. Chrome panelindäki **SigilHost Browser** nyşançasyna basyň.
2. Zynjyr nyşançasyna basyň, abuna salgysyny goýuň we «Ýüklemek» düwmesine basyň. Ýüklenenden soň kartoçka ýapylar.
3. Ping penjire açylanda özi başlaýar we ähli serwerler boýunça bir wagtyň özünde geçýär: setirler jogap gelişine görä doldurylýar, barlagyň hemmesi 10 sekuntdan köp wagt almaýar. Serwer saýlaň we «Birikdirmek» düwmesine basyň.
4. Profil kartoçkasyndaky tegelek ok abunany täzeleýär, spidometr pingi täzeden barlaýar.
5. Abuna kartoçkasyndaky «Abunany aýyrmak» çykgydy: ilkinji basyş 3 sekuntlyk tassyklamany açýar, ikinjisi abunany aýyrýar (proksi öçürilýär, Xray duruzylýar).
6. Sazlamalarda (dişli çarh) dili çalşyp, awtomatik täzelenmegi açyp ýa-da öçürip we täzelenmeleri barlap bolýar.

## Nämäni bilmek wajyp

- Proksi diňe Chrome-da (giňeltme ýüklenen profilde) işleýär; beýleki programmalar göni geçýär. Xray diňe `127.0.0.1:10808` diňleýär.
- Proksi açyk wagtynda Chrome ýapylsa, `xray.exe` Chrome indiki gezek işledilýänçä fonda galyp biler.
- Abuna we sazlamalar `chrome.storage.local`-da saklanýar; HWID we žurnallar — `%LOCALAPPDATA%\SigilHostBrowser`-da.
- HWID sözbaşylary (`x-hwid`, `x-device-os`, `x-ver-os`, `x-device-model`) ähli abunalara iberilýär; HWID goldamaýan serwerler olary äsgermez. `x-hwid` hemişe `sigilhostbrowser` bolýar, şonuň üçin `hwid.txt` enjam çägine täsir etmeýär.
- Marşrutlaşdyryş we `geoip`/`geosite` bazalary abunadan awtomatik alynýar; bazalara çykgytlar bolmasa, kömekçi işleýän stub döredýär. Sazlamalarda bu bölüm görkezilmeýär.
- Müşderiniň awtomatik täzelenmesi GitHub Releases arkaly işleýär; ony giňeltmäniň sazlamalarynda açyp ýa-da öçürip bolýar.

## Aýyrmak

1. Proksini «Üzmek» düwmesi bilen öçüriň.
2. `chrome://extensions` sahypasynda giňeltmäni aýyryň.
3. Registriň `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.sigilhost.xray`, `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.sigilhost.xray`, `HKCU\Software\Chromium\NativeMessagingHosts\com.sigilhost.xray` bölümlerini aýyryň.
4. `%LOCALAPPDATA%\SigilHostBrowser` papkasyny we arhiwden açylan `sigilhostbrowser` papkasyny aýyryň.

## Işläp düzmek

- Kömekçi `native\build.ps1` skripti bilen ýygnanýar (.NET Framework 4.x-den `csc.exe` gerek), `install.ps1` skripti bilen gurulýar.
- Reliz üçin arhiw `package.ps1` skripti bilen ýygnanýar → `dist\sigilhostbrowser.zip`.
- Xray konfigurasiýasyny barlamak: `xray\xray.exe run -test -c <faýl>`.
- Müşderiniň wersiýasy häzir `1.0.3`, kömekçiniň wersiýasy — `1.0.3`.
- Relizler we täzelenme arhiwi [GitHub Releases](https://github.com/murflauer/sigilhost-browser/releases/latest) sahypasynda çap edilýär.
