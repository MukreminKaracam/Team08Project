# Luna · Masal Atölyesi

React, TypeScript, Tailwind CSS ve shadcn/ui ile yerel web paneli. Duygu tarafında
**iki hazır Türkçe BERT sınıflandırıcısı + TabularisAI + iki bağımsız LLM judge (Codex ve Claude)**
çalışır. Seçilen yazar modeli son duygu bağlamıyla masalı yazar. Model eğitimi yapılmaz.

## Başlatma

Üst klasörde `./start-panel.sh`: bağımlılıkları hazırlar, ilk çalıştırmada üç modelin
CPU ortamını ve ağırlıklarını indirir, paneli derleyip başlatır. İlk kurulumda internet
ve yaklaşık 2 GB model indirmesi gerekir; Python ortamı ayrıca yer kaplar.

Panel: **http://localhost:5173**

Elle kurulum ve geliştirme:

```bash
bun install --frozen-lockfile
./emotion/setup.sh
bun run dev
```

Üretim sürümü: `bun run build` ardından `bun run start`. Port doluysa
`LUNA_PORT` ile boş bir port seçin. Sunucu yalnızca `127.0.0.1` üzerinde dinler.
Bun ve Python 3 gerekir. CPU PyTorch ve Python bağımlılıkları
`emotion/requirements.lock.txt` içinde sabitlenmiştir.

## Duygu modelleri

| Checkpoint | Etiketler | Kartta belirtilen lisans |
|---|---|---|
| [furkankarakuz/turkish-emotion-classifier](https://huggingface.co/furkankarakuz/turkish-emotion-classifier) | öfke, tiksinti, korku, mutluluk, üzüntü, şaşkınlık | MIT |
| [BurakshDev/berturk-turkish-emotion-8class](https://huggingface.co/BurakshDev/berturk-turkish-emotion-8class) | Yukarıdakiler + sevgi, nötr | CC-BY-NC-4.0 |
| [tabularisai/multilingual-emotion-classification](https://huggingface.co/tabularisai/multilingual-emotion-classification) | 11 etiket: sekiz ortak etiket + küçümseme, engellenmişlik, minnettarlık | MIT |

İlk ikisi BERTurk tabanının iki ayrı fine-tune edilmiş checkpoint'idir. Üçüncü
model XLM-RoBERTa tabanlı TabularisAI'dir; Türkçe dahil 23 dili destekler ve
LLM'lerle üretilmiş sentetik verilerle eğitilmiştir. Biz yeniden eğitim yapmıyoruz. Tam commit sürümleri `emotion/models.json` içinde sabittir ve
her çalışma kaydına yazılır. İkinci checkpoint'in lisansı ticari olmayan kullanım
şartı içerir. Model kartlarının farklı veri setlerinde verdiği başarı puanları,
bu uygulamanın başarı puanı olarak kullanılmaz.

Model dosyaları `.data/huggingface/`, CPU ortamı `.venv-emotion/` altında tutulur;
ikisi de Git dışında. Sınıflandırma önbellekteki safetensors dosyalarıyla CPU'da
çalışır; modelin uzaktan Python kodu çalıştırılmaz. `/api/emotion-models` hazır olma
durumunu ve sürümleri gösterir. Eksik kurulumda `./emotion/setup.sh` tekrar çalıştırılır.

## Gerçek işlem akışı

1. Ebeveyn günlük özeti, isteğe bağlı çocuk adı, yaş ve uzunluk seçer.
2. Python worker noktalama işaretleriyle cümleleri ayırır. Uzun cümleler BERTurk için 128, TabularisAI için 192 tokenlık
   taşma pencerelerine bölünür; son tokenlar sessizce atılmaz. Her model her pencere
   için kendi etiket skorlarını üretir. BERTurk modelleri tek etiketlidir ve softmax
   kullanır; özet dağılımı içerik token sayısıyla ağırlıklandırılmış ortalamadır.
   TabularisAI çok etiketlidir ve **bağımsız sigmoid** kullanır. Her etiket için
   pencerelerdeki en yüksek skor alınır ve 0,50 eşiğini geçen etiketler seçilir.
   Bu maksimum birleştirme, farklı cümlelerdeki duyguları korumak için uygulama
   tercihidir; kalibre edilmiş belge olasılığı veya model kartındaki test düzeni
   değildir. Daha fazla pencere yanlış pozitifleri artırabilir; insan etiketli
   geliştirme verisiyle değerlendirilmelidir. Eşiği geçen etiket yoksa boş liste
   korunur, otomatik nötr etiketi uydurulmaz. En yüksek skor ayrıca gösterilir.
3. Codex ve Claude aynı özgün metni ve üç modelin cümle/özet tahminlerini ayrı
   isteklerde inceler. Model isimleri gizlenir: A/B/C sırası iki judge arasında ters
   çevrilir, başlangıç sırası kayıt kimliğine göre döndürülür. Judge'lar birbirinin
   cevabını ve henüz üretilmemiş hikâyeyi görmez. Etiket uzayı farklılığı ve skorların
   karşılaştırılamayacağı istemde açıklanır; etiket listelerinden model kimliğinin
   bütünüyle gizlendiği iddia edilmez.
4. Her judge üç adayın tamamı için destekleniyor/kısmen/desteklenmiyor yorumu, kendi duygu
   etiketleri ve özgün metinden birebir dayanaklar verir. Dayanaklar kodla doğrulanır.
   Bu, kısa kullanıcı açıklamasıdır; özel düşünce akışı değildir.
5. Nihai etiketler judge'ların **kesişimi**dir. Kesişim yoksa birleşim yalnızca belirsiz
   olasılıklar olarak kullanılır. Her etiket farkında veya judge belirsizliğinde sonuç
   `uncertain=true` olur. Farklı yorumlar kayıttan silinmez. Tema, destek ihtiyacı ve
   yaratıcı yön, seçilen hikâye yazarının judge cevabından alınır.
6. Seçilen Codex, Claude veya yerel Qwen, bu bağlamla Türkçe masal üretir. Aynı CLI judge ve yazar
   rollerinde kullanılsa da çağrılar ayrı oturumlardır. Normal bir çalışmada iki judge
   çağrısı ve bir hikâye çağrısı yapılır. İki judge'dan biri başarısızsa kısmi sonuçlar
   gösterilir ve masal üretilmez; uydurma sonuçla devam edilmez.

“Duyguların izinde” kartında üç modelin tüm etiket skorları, iki judge
yorumu ve özgün metin dayanakları sekme değiştirmeden birlikte görünür.
Cümlelerin tüm skorları ve judge başına aday değerlendirmeleri/tema/masal yönü
aynı karttan açılır. Uzlaşı/uyuşmazlık ve masala aktarılan son duygular ile
tema/yaklaşımın hangi judge’dan alındığı ayrıca gösterilir. Aşamalar SSE ile gerçek duruma göre güncellenir.
Model yüzdeleri **kalibre edilmemiş softmax veya sigmoid skorlarıdır**; doğruluk oranı veya
modeller arasında karşılaştırılabilir güven değildir. TabularisAI skorlarının toplamı
%100 olmak zorunda değildir. Üç ek etiket judge ve uzlaşı şemasında ayrı korunur. Birinci modelde nötr sınıfı
yoktur; nötr bir metni mevcut altı etiketten birine zorunlu olarak yerleştirir.
LLM uzlaşısı insan referans etiketi veya doğruluk kanıtı değildir.

## CLI girişleri ve veri akışı

```bash
codex login status
claude auth status
```

**İki CLI hesabının da girişi gerekir.** Gerekirse `codex login` ve
`claude auth login`. Ayrıca API anahtarı gerekmez. Yerel Qwen yazarı seçilirse Ollama servisi gerekir. Hesapların kullanım
limitleri geçerlidir. Sınıflandırıcılar yereldir; özgün günlük özeti ve aday sonuçlar
judge isteklerinde ilgili sağlayıcılara gönderilir.

Codex `exec --json --output-schema` ile salt okunur sandbox'ta, Claude
`--print --output-format json --json-schema` ile araçları kapalı çalışır. Sabit
komutlar kabuktan geçirilmez; günlük özet stdin üzerinden verilir. Her çağrı ayrı
geçici dizinde çalışır. Panel, açık terminal konuşmasını devralmaz; mevcut CLI
kimlik doğrulamasını kullanarak yeni işlemler açar. CLI sürümleri kayda yazılır;
alttaki LLM, ilgili CLI hesabının varsayılanıdır ve bu sürümde ayrıca sabitlenmemiştir.
Oturum dosyaları/tokens tarayıcıya ve uygulama geçmişine kopyalanmaz.

## Saklama ve mevcut sınırlar

Girdi, model sürümleri/tahminleri, judge yorumları, uyuşmazlık ve hikâye
`.data/runs.json` içine kaydedilir. Tek işlem eşzamanlı çalışır. Durdur düğmesi
panelin başlattığı işlemleri iptal eder. Kitaplık, arama, yeniden açma, kopyalama
ve `.txt` indirme vardır. Önceki tek LLM kayıtları korunur ve eski akış olarak
etiketlenir. Önceki iki BERT modelini kullanan kayıtlar da sürüm bilgisiyle korunur;
onlara TabularisAI sonradan çalışmış gibi sonuç eklenmez.

Geliştirme için direct zero-shot karşılaştırması ve kör insan puanlama ekranı vardır.
Sesli masal kurulumu ve yerel model seçenekleri aşağıda açıklanmıştır.
Önceki Python baseline deneyi ayrı iş akışıdır. Sabit test
verisi, insan duygu etiketleri ve kör hikâye değerlendirmesiyle bilimsel kıyaslama
henüz yapılmadı. Yazılım kontrolleri bunun yerine geçmez.

## Kontroller

```bash
bun run test
bun run build
bun run test:ensemble
bun run test:e2e
```

`test:ensemble` gerçek üç checkpoint, Codex judge, Claude judge ve bir hikâyeyi
uçtan uca çalıştırır. `test:e2e` her iki CLI'yi hikâye yazarı olarak da dener;
kopyalama, indirme, kitaplık ve iptali kontrol eder. Çalışan panel ve sistem Chrome'u
gerekir; `LUNA_TEST_URL` ile adres değiştirilebilir. **Bu iki komut gerçek hesap
kotası kullanır.** Birim testlerindeki yapay çıktılar geçici test dizinlerindedir;
uygulama kitaplığına eklenmez.

Önceki iki modelli sürümde 13 birim kontrolü ve gerçek ensemble tarayıcı kontrolü geçti. Gerçek
örnekte 6 etiketli model korku, 8 etiketli model üzüntü seçti; iki judge üzüntü ve
korkuda uzlaştı. Ardından 296 kelimelik “Ayşe ve Papatyalı Minder” üretildi.
390/720/800/1024/1512 px genişliklerde yatay taşma görülmedi. Bu geliştirme örneği
başarı oranı vermez. Yeni üç modelli kontrol raporu: `test-results/ensemble-browser-report.json`.

TabularisAI eklendikten sonra 16 birim kontrolü geçti. Beş gerçek Türkçe geliştirme
girdisinde üç modelin ham çıktıları doğrulandı; çok etiketli skorlar normalize
edilmedi. Yeni ensemble tarayıcı kontrolü üç model, 25 etiket skoru ve her judge
için üç aday değerlendirmesi bekler. Bunlar doğruluk/başarı oranı değildir.

Üç modelli gerçek uçtan uca tarayıcı kontrolü de geçti: her judge üç adayı inceledi;
kısmi uzlaşı ve belirsizlik korunarak 308 kelimelik “Ayşe ve Pencere Yanındaki
Küçük Yuva” üretildi. Eski iki modelli kayıtlar, 25 skorun aynı kartta görünmesi,
beş ekran genişliği ve uzun etiketlerde taşma ayrıca kontrol edildi.

## Direct baseline ve insan değerlendirmesi

Panelde **Deney karşılaştırması** veya `http://localhost:5173/#comparison`:
aynı girdiyi, aynı açık writer model kimliğiyle direct zero-shot ve duygu bağlamlı
iki yoldan üretir. Ortak hikâye isteminin talimatları birebir aynıdır; yalnızca
`emotion_context` eklenir. Direct ayrı duygu modeli/judge çalıştırmaz. Diğer yol
üç classifier + iki judge kullanır. İki yolun çalışma sırası rastgele seçilip saklanır;
aynı anda bir karşılaştırma/masal çalışır. Her iki sonucun hataları ve iptalleri saklanır.
CLI'ye writer için `--model` verilir; Codex varsayılanı bu bilgisayarda gözlenen
`gpt-6.1-sol` kimliğidir (`LUNA_CODEX_MODEL` ile değişir). Claude için açık kimlik
formda veya `LUNA_CLAUDE_MODEL` ile verilir; `sonnet` gibi değişken takma adlar
karşılaştırmada kabul edilmez. Provider'ın model kimliğini zaman içinde nasıl
sürümlediği ayrıca raporlanmalıdır; bu uygulama deterministik üretim garantilemez.
Judge modelleri bu sürümde CLI varsayılanlarını kullanmaya devam eder.

İki masal tamamlanınca iki farklı değerlendirici kodu için ayrı bağlantılar açılır.
Her bağlantıda iki masalın sırası ayrı rastgele belirlenir; yöntem/model isimleri,
çalışma süreleri ve analiz sonuçları verilmez. Bu etiket körlemesidir: yerel
uygulamada rater kodları kimlik doğrulaması değildir. İki farklı insanın kendi
başlarına puanlaması ve yönetici/kitaplık ekranlarını görmemesi ekip sorumluluğudur.
Her kişi iki masala duygu uyumu ve yapı için 1–5 puan, güvenlik için var/yok girer.
Hiçbir puan önceden seçilmez/LLM ile doldurulmaz. Hata kategorisi ve güvenlik
işaretinde masal gövdesinden birebir alıntı gerekir. Kaydedilen form değiştirilemez.
Puanlama ankrajları ve taslak güvenlik listesi değerlendirme ekranında bulunur;
nihai testten önce ekipçe netleştirilip sabitlenmelidir.

Kalite tablosuna yalnız iki kişiyle tamamen puanlanmış eşleşmiş çiftler girer.
Rater ve tekrarlar önce aynı günlük özeti içinde ortalanır; aynı özet/isim/yaş/uzunluk
tekrarları bağımsız örnek sayılmaz. Ortalama ve B−A farkı, en az iki farklı girdiyle
10.000 tekrarlı, seed=2026 girdi-kümesi paired percentile bootstrap ile %95 aralık
alır. Tek girdide aralık verilmez. Güvenlik oranında herhangi bir rater'ın işareti
o hikâyeyi ihlalli sayar; oran yalnız tamamen puanlanmış hikâyeler üzerindedir.
Birebir rater uyumu ayrıca sayılır; kappa/ICC iddiası yapılmaz. Baseline kategori
sayıları iki rater'ın işaretlerinin birleşimidir; 30 gerçek hata şartını otomatik
karşılamaz, insan konsolidasyonu gerekir. Kayıtlı puan yoksa metrikler `null`/“—”.

Toplam işlem süresi, kelime sayısı, uzunluk uyumu, başarısızlık ve iptal sayıları
automatik kaydedilir. Farklı writer/model/ortak istem sürümleri ayrı raporlanır.
Bu karşılaştırma tüm ek pipeline'ın etkisini ölçer; fark yalnız bir BERT modeline
veya yalnız duygu analizine nedensel olarak yüklenemez.

Karşılaştırmalar ve gizli sıra eşlemeleri `.data/comparisons.json`, masallar ve tam
yazım istemleri `.data/runs.json` içinde yerel tutulur. CSV dışa aktarımı yönetici
sayfasındadır; API: `/api/comparison-export`. Metrik JSON'u:
`/api/comparison-metrics`. Değerlendiriciye yalnız `/#evaluate/<token>` bağlantısı
verilir. **Tüm bu kayıtlar geliştirme (`dev`) denemesidir.** Test kümesi dondurulmuş,
insan sonuçları oluşmuş veya bilimsel üstünlük kanıtlanmış sayılmaz. Önceki audit
raporu bu özelliğin eklenmesinden önceki durumu belgelemektedir.

Yeni birim kontrolleri aynı ortak istem, sabit writer, direct'in analizsiz oluşu,
kör sıra eşlemesi, boş/tek-rater puanların dışlanması, tekrarlarda kümeleme,
bootstrap, güvenlik birleştirmesi ve hata durumlarını sınar. `bun tests/comparison-browser.ts`
gerçek iki-yöntem üretimi yapar ve **insan puanı göndermez**; CLI kotası kullanır.

Karşılaştırma eklendikten sonra 21 birim kontrolü geçti. Gerçek geliştirme
çiftinde direct 301, duygu bağlamlı yol 288 kelime üretti; aynı writer ve ortak
talimatlar doğrulandı. İki boş rater bağlantısı açıldı, gerçek insan puanı
gönderilmedi. Form kaydetme kontrolü yalnız yakalanan/intercept edilen yazılım
fixture istekleriyle yapıldı; üretim kayıtlarına test puanı yazılmadı.

## Yerel Qwen yazarı (Ollama)

Masal yazarı seçiminde **Qwen · Yerel Ollama** vardır. Mevcut yerel servis
`127.0.0.1:11434` üzerinden kullanılır; otomatik model indirilmez. Bu makinede
`qwen2.5:3b-instruct` ve varsayılan `qwen2.5:7b-instruct` kuruludur. Normal masal
ekranındaki Qwen seçeneği 7B kullanır; karşılaştırmada kurulu model ve ortak seed
seçilebilir. Ollama bağlantı ve model durumu `/api/comparison-config` içindedir.

İki yazım yolunda aynı Ollama checkpoint digest'i ve seçenekler kullanılır:
seed=17 (formdan değişir), temperature=0.7, num_predict=2048, num_ctx=4096 ve
num_thread=4. Kurulu tag/digest ve Ollama sürümü başlangıçta kaydedilir; her yazım
öncesi digest yeniden kontrol edilir. Kayıtta gerçek token sayıları, sunucu yükleme/
üretim süreleri ve done_reason da saklanır. CPU'da çalışması yavaş olabilir;
çıkarsama zaman aşımı 15 dakikadır. İptal yalnız ilgili HTTP isteğini kapatır;
paylaşılan Ollama servisini veya başka modelleri kapatmaz. Token sınırında
kesilmiş veya geçersiz JSON çıktısı tamamlanmış masal sayılmaz; sessiz tekrar ya
da Codex'e yazar fallback'i yapılmaz. Hedef kelime sayısı tutmazsa uyarı korunur.

**Qwen yalnız yazardır.** Duygu bağlamlı yolda üç yerel sınıflandırıcı ve güçlü
Codex/Claude judge'ları kalır; tema/ihtiyaç/yön için Codex judge kaynağı kullanılır
ve kaydedilir. Bu deney, küçük yazara tüm ek destek akışının katkısını ölçer;
farkı yalnız BERT'lere bağlamaz ve bütün hattı çevrimdışı yapmaz. Direct yol yalnız
Qwen kullanır. Codex/Claude judge yanıtları bu sürümde varsayılan modellerindendir.

Metrik grupları provider/model/ortak istem dışında yerel digest, Ollama sürümü ve
üretim ayarlarını da ayırır. Seed tekrarları aynı grupta kalır; aynı girdi tekrarları
yine tek bootstrap kümesidir. İnsan puanı olmadan kalite metriği üretilmez.

`bun tests/ollama-browser.ts` önceki Deniz girdisinin aynısıyla gerçek 7B çiftini
çalıştırır; CLI judge kotası ve yerel CPU kullanır, insan puanı göndermez. Rapor
`test-results/qwen7b-browser-report.json` dosyasındadır.

İlk Qwen geliştirme çağrısında JSON biçim doğrulaması başarısız oldu ve karşılaştırma
başarısız olarak korundu (`aec0d980-6a0a-4756-922e-39a809312f36`). Aynı isteğin tanı
amaçlı tekrarında geçerli 9 paragraf/218 kelime geldi; bu, baseline sonucu veya
başarılı karşılaştırma olarak sayılmaz. Ortak JSON şeması mevcut doğrulayıcının
başlık/dize uzunluğu ve 2–20 paragraf koşullarıyla eşitlendi; iki yönteme aynı
şema uygulanır ve değişiklik yeni protokol hash'i oluşturur. Kelime/anlatı hedefi
değişmedi. Sonraki denemelerde ham Ollama yanıtı ve biçim doğrulama sorunları da
kaydedilir; eski başarısız kayıt sonradan başarıya çevrilmez.

Qwen 7B ile Deniz geliştirme örneğinde yeni biçim şemasıyla iki yol tamamlandı:
direct 230 kelime / 121,5 sn; duygu bağlamlı 242 kelime / 158,3 sn. İkisi de
250–350 kelime hedefine kısa kaldı; uyarılar korundu. İki yazımın digest/seed/
seçenekleri ve ortak istemi eşleşti; üç sınıflandırıcı/iki judge çalıştı. Bunlar
tek geliştirme örneği, insan kalite puanı veya üstünlük sonucu değildir. Metinlerde
Türkçe/tutarlılık sorunları gözlendi; belirsiz duygu bağlamı verilmesi yazarın
belirsizliği her zaman korumasını sağlamadı. 26 birim kontrolü ve gerçek Qwen
tarayıcı kontrolü geçti. İlk başarısız çağrı ayrıca geçmişte tutulur.

## Sesli masal

Bir masalın ekranında **Sesli masal** bölümünden anlatıcıyı seçip **Masalı seslendir** düğmesine basın. Sesi dinledikten sonra **Dinledim, onayla** ile o kaydı onaylayıp WAV dosyasını indirebilirsiniz. Yeniden seslendirme yeni bir onay gerektirir.

Standart Türkçe ses Linux üzerinde Python 3 ve eSpeak NG kitaplığıyla yerel olarak çalışır. Ubuntu’da kitaplık ve Türkçe ses verileri `libespeak-ng1` ve `espeak-ng-data` paketlerindedir. Ebeveyn kaydı bu ses için gerekmez.

### Ebeveyn sesi ve transkript kontrolü

İki model de yerel klasörden yüklenir. XTTS-v2 modelini kullanım koşullarına uygun olarak edinin. Örnek kurulumu panelin `web` dizininden yapın.

```sh
python3 -m venv .venv-audio
.venv-audio/bin/python -m pip install torch torchaudio torchcodec --index-url https://download.pytorch.org/whl/cpu
.venv-audio/bin/python -m pip install coqui-tts==0.29.0 faster-whisper==1.2.1 huggingface-hub
.venv-audio/bin/hf download coqui/XTTS-v2 config.json model.pth vocab.json speakers_xtts.pth --local-dir .audio-models/xtts
.venv-audio/bin/hf download Systran/faster-whisper-small --local-dir .audio-models/whisper
export LUNA_AUDIO_PYTHON="$PWD/.venv-audio/bin/python"
export LUNA_XTTS_MODEL="$PWD/.audio-models/xtts"
export LUNA_WHISPER_MODEL="$PWD/.audio-models/whisper"
../start-panel.sh
```

Ebeveyn sesi seçildiğinde ses sahibinin izni ve 3–60 saniyelik, 16 bit PCM WAV kayıt gerekir. Dosya boyutu sınırı 5 MB. Panel, kayıt ve masalı bu işlem için yerel Python sürecine verir. Referans kayıt geçici dosyadır ve işlem sonunda silinir. Üretilen WAV ve onay durumu panelin yerel veri dizininde kalır.

Whisper varsa panel Türkçe dökümü ve özgün masala göre kelime hata oranını gösterir. Bu oran, seslendirme ile otomatik transkripsiyondaki farkları birlikte yansıtabilir. Whisper yoksa panel bunu belirtir ve kayıt dinlenerek kontrol edilebilir.

Model kaynakları [XTTS-v2](https://huggingface.co/coqui/XTTS-v2) ve [faster-whisper](https://github.com/SYSTRAN/faster-whisper).
