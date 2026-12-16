# GPSA STORE LEDGER - App (simu, tablet, kompyuta)

Hii ni software ya STORE LEDGER (zamani Chrome extension v1.3.1) sasa kama app ya kukaa kwenye
simu (Android), tablet na kompyuta (Windows). Inafungua ukurasa halisi wa login wa GIMIS
(https://gimis.gpsa.go.tz/login); user anaingia kama kawaida, kisha STORE LEDGER inafunguka yenyewe:
chagua depot / category / item / tarehe, bonyeza **Generate**, Excel ya STORES LEDGER inatoka.

- Password haihifadhiwi na app; login inafanyika kwenye ukurasa wa GIMIS wenyewe.
- Mantiki ya Excel ni ile ile ya extension (Received / Issued / Balance / Value, rows 35 kwa ukurasa).
- Simu/tablet: faili la Excel linatoka kwenye "share sheet" (Save to Files / Drive / Excel / WhatsApp).
- Kompyuta: faili linahifadhiwa kwenye folder la Downloads na kufunguka lenyewe.

## Kasi (tofauti na app ya BIN CARD)
- App inafunguka papo hapo: dirisha na nembo vinaonekana mara moja, hakuna kusubiri mafaili kusomwa.
- Ukurasa wa login unaonekana mapema (bila kusubiri upakiaji wote kuisha).
- **Wakati wa kuandika email na password, panel ya STORE LEDGER haipo kabisa** (haijengwi, haina timers).
  Ukurasa wa login ni mwepesi kama Chrome. Panel inajengwa mara tu GIMIS inapoondoka kwenye /login.
- Kuangalia sasisho kunasubiri sekunde 25 ili kusishindane na login kwenye mtandao.

## Kuweka kwenye GitHub (REPO MPYA, tofauti na ya BIN CARD)
1. Toa (extract) zip kwenye folder, mfano `C:\store_ledger_app`.
2. Kwenye github.com: **New repository**, jina mfano `store-ledger-app`. Usitumie repo ya BIN CARD
   (kila repo ina feed yake ya sasisho "latest").
3. Kwenye folder hilo:

       git init
       git add .
       git commit -m "GPSA STORE LEDGER app v1.0.0"
       git branch -M main
       git remote add origin https://github.com/JINA_LAKO/store-ledger-app.git
       git push -u origin main

4. Kichupo cha **Actions**: build inaanza yenyewe (dakika 10-15). Ikiisha, chini ya run kuna **Artifacts**:
   - `GPSA-STORE-LEDGER-android-apk` -> `app-release.apk` (simu na tablet)
   - `GPSA-STORE-LEDGER-windows-setup` -> `GPSA-STORE-LEDGER-Setup.exe` (Windows 10/11, kompyuta)
5. Android: peleka APK kwenye simu, ifungue, ruhusu "Install unknown apps" ukiombwa.

## Sasisho
`git add . && git commit -m "update" && git push` - app za watumiaji zinajisasisha zenyewe.
Usifute folder `ci/` (saini ile ile ndiyo inaruhusu APK mpya kuingia juu ya ya zamani).

## Mambo ya kujua
- Windows inahitaji "WebView2 Runtime" (Setup.exe inaiweka ikikosekana).
- Back kwenye Android inarudi nyuma ndani ya GIMIS; ikiisha, app inafungwa.
- iPhone/iPad haijajumuishwa (inahitaji akaunti ya Apple Developer).
- Nembo ya app imetoka kwenye icon ya extension (128px, imekuzwa hadi 512px). Ukiwa na nembo ya ubora
  wa juu, weka kama `assets/icon/icon.png` (512x512) kabla ya build.
- Build ya kwanza ikitoa kosa kwenye Actions, nitumie ujumbe wa kosa nitarekebisha.
