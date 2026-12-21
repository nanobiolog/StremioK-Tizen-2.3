# Stremio Sunucu (Android APK)

Tizen 2.3 Samsung TV istemcisi için **düşük ısınmalı yerel ağ torrent arabellekleme ve aktarım sunucusu**.

- **Türkçe arayüz**, koyu tema ve özel uygulama ikonu (`assets/icon-512.png`).
- **Kategoriler, afişler, özetler ve altyazılar** TV istemcisinde internetten alınmaya devam eder.
- TV’de bir film/dizi açıldığında torrent **telefonda** (libtorrent4j `2.1.0-39`) kayan pencere (sliding-window) ile arabelleğe alınır ve yerel ağdan HTTP Range (`206 Partial Content`) ile TV’ye aktarılır.
- **Isınma koruması**:
  - 3 profil: **Eko (En Serin)**, **Dengeli (Önerilen)**, **Hızlı**.
  - **Otomatik soğutma**: pil sıcaklığı `39°C` üzerine çıktığında Eko moda, `42°C` üzerine çıktığında Soğutma Korumasına otomatik geçer (`37°C` altına inene kadar korur).
  - **Boşta uyku modu**: aktif yayın yokken libtorrent oturumu duraklatılır ve WakeLock/WifiLock bırakılır.
  - **Kayan pencere + sıfır seeding**: gereksiz uzak parça indirme ve upload kapalıdır; plaintext tercih edilerek RC4 CPU yükü azaltılır.
  - **Ekran kapalıyken akış** ve **yayın bitince geçici dosyaları otomatik silme**.
- **Çift yönlü cihaz bulma**:
  - TV istemcisi aynı ağdaki aktif sunucu portunu (`18420`, yedek `18421–18424`) otomatik tarar ve üst menüde **Telefon Bağlı** durumunu gösterir.
  - Telefondan bağlı TV’ler arasından seçim yapılabilir veya **Samsung TV Tara** (SSDP + port `8001/api/v2/`) ile TV bulunup seçilebilir ve Stremio uygulaması açılabilir.
  - Otomatik tarama kapalıysa/engelliyse QR kod veya manuel `IP:Port` girilebilir.

## Kurulum

GitHub Actions / Releases üzerinden **StremioSunucu-arm64-v8a.apk** (modern telefonlar için) veya emin değilseniz **StremioSunucu-universal.apk** dosyasını indirip kurun.
