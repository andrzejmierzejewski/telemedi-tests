# Telemedi - testy automatyczne (Playwright + TypeScript)

Testy ścieżki umawiania konsultacji z receptą na `testyautomatyczne.telemedi.com`.

## Uruchomienie

```bash
git clone https://github.com/andrzejmierzejewski/telemedi-tests.git
cd telemedi-tests
cp .env.example .env      # Windows cmd: copy .env.example .env
                          # otwórz .env i wpisz TELEMEDI_LOGIN oraz TELEMEDI_PASSWORD
                          # konta wspólnego (jedyne miejsce z danymi konta)
npm install               # instaluje zależności i przeglądarkę Chromium
npm test                  # uruchamia wszystkie testy (1 test @known-bug failuje celowo)
```

Raport HTML: `npm run report`. Node.js 20+.

## Co jest testowane (`tests/a_mierzejewski_test.spec.ts`)

1. **Ścieżka umówienia konsultacji**: logowanie, Umów się, Recepta, Chlamydia, Macromax, zgody, przejście do tpay (tam test się kończy, płatności nie testujemy), powrót na stronę główną, anulowanie konsultacji.
2. **Zgody (dodatkowe testy)**: bez którejkolwiek z 3 zgód rezerwacja jest blokowana (komunikat "Pole jest wymagane", brak żądania POST tworzącego konsultację). "Zaznacz wszystkie" zaznacza wszystkie zgody.
3. **Test regresyjny `@known-bug` (ma prawo failować)**: nieistniejący kod rabatowy w „Wizycie zdalnej" powinien dać komunikat, że kod jest błędny lub nie istnieje, a dziś pokazuje ogólne „Coś poszło nie tak, spróbuj ponownie później." (API zwraca 400 z „The code ... does not exist."). **Dziś świeci na czerwono, po poprawce przejdzie na zielono.** `npm run test:stable` uruchamia wszystko poza testami `@known-bug` (np. dla CI). Nie tworzy rezerwacji.

## Środowisko współdzielone

- Test rozpoznaje **własną** konsultację po `id` z odpowiedzi `POST /api/v2/consultations`, sprawdza ją na liście nadchodzących konsultacji i nigdy nie anuluje cudzych (żądanie anulowania innej konsultacji jest blokowane).
- Konsultacja jest anulowana także wtedy, gdy test padnie w połowie (`afterEach`).
- Brak ponowień (`retries: 0`) i brak testów błędnego hasła, bo 5 błędnych logowań blokuje konto wspólne na 5 minut.
