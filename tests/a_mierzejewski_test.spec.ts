import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
 
/**
 * Telemedi - prescription consultation booking (recruitment task, Task 1).
 *
 * Environment is SHARED with other candidates, so:
 *  - we identify OUR consultation by the id returned from POST /api/v2/consultations,
 *  - we never cancel anybody else's consultation (cancel requests for foreign ids are aborted),
 *  - we clean up in afterEach, also when a test fails halfway,
 *  - we never touch the payment operator page beyond checking that we were redirected there.
 */
 
const LOGIN = process.env.TELEMEDI_LOGIN;
const PASSWORD = process.env.TELEMEDI_PASSWORD;
 
// Matches the booking endpoint regardless of host (path only).
const CONSULTATIONS_PATH = /\/api\/v2\/consultations\/?$/;
const MAX_CANCEL_ATTEMPTS = 15;
 
const CONSENTS = [
  { name: 'phone/chat contact', label: /kontaktować telefonicznie lub na czacie/ },
  { name: 'no guarantee of prescription', label: /nie gwarantuje otrzymania wnioskowanej recepty/ },
  { name: 'obligation to join the chat', label: /do wejścia w konsultację czat z lekarzem/ },
] as const;
 
// ---------------------------------------------------------------- helpers
 
async function login(page: Page): Promise<void> {
  if (!LOGIN || !PASSWORD) {
    throw new Error('Missing TELEMEDI_LOGIN / TELEMEDI_PASSWORD. Copy .env.example to .env and fill it in.');
  }
  await page.goto('/pl/login');
  await page.getByRole('textbox', { name: /E-mail, PESEL lub identyfikator/ }).fill(LOGIN);
  await page.getByLabel(/^Hasło/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Zaloguj się', exact: true }).click();
  // Never retry a failed login here: wrong passwords lock the shared account for everyone.
  await expect(page).toHaveURL(/\/pl\/?$/);
  // Cookie banner sits at the bottom of the page and can cover buttons.
  await page.getByRole('button', { name: 'Akceptuję', exact: true }).click({ timeout: 3_000 }).catch(() => undefined);
}
 
/** From the main page to the consent screen of Chlamydia -> Macromax. */
async function openMacromaxConsultation(page: Page): Promise<void> {
  // The button's accessible name starts with an icon-font glyph, so `exact: true` would not match.
  await page.getByRole('button', { name: /Umów się$/ }).click();
  await page.getByText('Recepta', { exact: true }).click();
  await expect(page).toHaveURL(/make-prescription-consultation/);
  await page.getByText('Chlamydia', { exact: true }).click();
  // The consent form looks ready before it is: until GET /api/v2/doctors/{id} has answered,
  // a click on "Umów za 59.00 PLN" is silently ignored (no validation, no booking, no message).
  // Seen in traces: every failing run clicked before that response, every passing run after it.
  // So we wait for the same data the app waits for, instead of a fixed sleep.
  const formDataLoaded = Promise.all([
    page.waitForResponse((r) => /\/api\/v2\/doctors\/[0-9a-f-]{36}/i.test(r.url()) && r.ok()),
    page.waitForResponse((r) => r.url().includes('/api/v2/consultations/check-price') && r.ok()),
  ]);
  await page.getByText('Macromax', { exact: true }).click();
  await formDataLoaded;
  await expect(page.getByText('Twoja konsultacja z e-receptą')).toBeVisible();
}
 
/**
 * The real <input type="checkbox"> is visually hidden (custom styled), so Playwright's check()
 * refuses it as "not visible". Each input has a <label for="<id>"> with the consent text,
 * so we click the label - exactly what a user does - and then assert the state on the input.
 */
async function setChecked(checkbox: Locator, checked = true): Promise<void> {
  if ((await checkbox.isChecked()) !== checked) {
    const id = await checkbox.getAttribute('id');
    if (!id) throw new Error('Consent checkbox has no id, cannot find its <label for>.');
    await checkbox.page().locator(`label[for="${id}"]`).click();
  }
  await expect(checkbox).toBeChecked({ checked });
}
 
function consentBoxes(page: Page) {
  return {
    selectAll: page.getByRole('checkbox', { name: 'Zaznacz wszystkie' }),
    items: CONSENTS.map((consent) => page.getByRole('checkbox', { name: consent.label })),
    // Not the "Umów za 0 PLN*" button - that one is out of scope.
    submit: page.getByRole('button', { name: /Umów za 59\.00 PLN/ }),
    errors: page.getByText('Pole jest wymagane'),
  };
}
 
/** The request the main page makes to list upcoming consultations (used to find OUR one by id). */
function waitForPlannedList(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.request().method() === 'GET' &&
      CONSULTATIONS_PATH.test(new URL(r.url()).pathname) &&
      new URL(r.url()).searchParams.get('status') === 'planned' &&
      // the full list (limit=999), not the paginated or time-filtered variants the page also calls
      !new URL(r.url()).searchParams.has('page') &&
      !new URL(r.url()).searchParams.has('startVisitAt') &&
      r.ok(),
  );
}
 
/**
 * Cancels OUR consultation through the UI (Anuluj -> "Tak, odwołuję").
 * The page may also show other candidates' unpaid consultations, so for every candidate card
 * we confirm the cancel dialog only while a request guard blocks every write request that
 * does not carry our consultation id. Returns true once our cancel request succeeded.
 */
async function cancelOwnConsultation(page: Page, consultationId: string): Promise<boolean> {
  const ownId = consultationId.toLowerCase();
 
  for (let attempt = 0; attempt < MAX_CANCEL_ATTEMPTS; attempt++) {
    await page.goto('/pl');
    const cancelButtons = page.getByRole('button', { name: /Anuluj$/ });
    await cancelButtons.first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
    if (attempt >= (await cancelButtons.count())) return false;
 
    // Strict guard, active only while this one cancel attempt is in flight: every non-GET API
    // request that does not carry OUR consultation id (in the URL or the body) is aborted.
    // This way we can never cancel another candidate's consultation, whatever the shape of
    // the cancel endpoint is (id in the path, in the body, or a different endpoint altogether).
    const guard = async (route: Route) => {
      const request = route.request();
      if (request.method() === 'GET' || request.method() === 'OPTIONS') return route.continue();
      const carriesOwnId =
        request.url().toLowerCase().includes(ownId) || (request.postData() ?? '').toLowerCase().includes(ownId);
      if (!carriesOwnId) {
        return route.abort();
      }
      return route.continue();
    };
 
    await page.route('**/api/**', guard);
    try {
      const cancelResponse = page
        .waitForResponse(
          (response) =>
            response.request().method() !== 'GET' &&
            (response.url().toLowerCase().includes(ownId) ||
              (response.request().postData() ?? '').toLowerCase().includes(ownId)),
          { timeout: 10_000 },
        )
        .catch(() => null);
 
      await cancelButtons.nth(attempt).click();
      await page.getByRole('button', { name: 'Tak, odwołuję' }).click();
 
      const response = await cancelResponse;
      // Success = our own cancel request went through. Aborted foreign requests are expected here.
      if (response?.ok()) return true;
    } finally {
      await page.unroute('**/api/**', guard);
    }
  }
  return false;
}
 
// ---------------------------------------------------------------- per-test state
 
let createdIds: string[] = [];
const cancelledIds = new Set<string>();
 
test.beforeEach(async ({ page }) => {
  createdIds = [];
  cancelledIds.clear();
 
  // Remember every consultation created by this test, so cleanup works even if the test fails.
  page.on('response', async (response) => {
    if (
      response.request().method() === 'POST' &&
      CONSULTATIONS_PATH.test(new URL(response.url()).pathname) &&
      response.ok()
    ) {
      try {
        const body = (await response.json()) as { id?: unknown };
        if (typeof body.id === 'string') createdIds.push(body.id);
      } catch {
        // Body can be unavailable when the page navigates away; the test itself also reads it.
      }
    }
  });
 
  await login(page);
});
 
test.afterEach(async ({ page }) => {
  for (const id of createdIds) {
    if (cancelledIds.has(id)) continue;
    const ok = await cancelOwnConsultation(page, id).catch(() => false);
    if (!ok) console.warn(`[cleanup] Could not cancel consultation ${id}. Please cancel it manually.`);
  }
});
 
// ---------------------------------------------------------------- tests
 
test('prescription consultation (Chlamydia, Macromax): booking, tpay handoff, cancel', async ({ page }) => {
  await test.step('Open the Macromax consultation form', async () => {
    await openMacromaxConsultation(page);
    await expect(page.getByText(/Do zapłaty \(konsultacja receptowa\):.*59\.00 PLN/)).toBeVisible();
  });
 
  const { selectAll, items, submit } = consentBoxes(page);
  let consultationId = '';
 
  await test.step('Accept all consents and book for 59.00 PLN', async () => {
    await setChecked(selectAll);
    for (const item of items) await expect(item).toBeChecked();
 
    const bookingResponse = page.waitForResponse(
      (response) => response.request().method() === 'POST' && CONSULTATIONS_PATH.test(new URL(response.url()).pathname),
    );
    await submit.click();
 
    const response = await bookingResponse;
    expect(response.status(), 'POST /api/v2/consultations').toBe(201);
    const body = await response.json();
    consultationId = body.id;
 
    expect(consultationId).toBeTruthy();
    expect(body.status).toBe('consultation.status.reserved');
    expect(body.is_payed).toBe(false);
    expect(Number(body.cost)).toBe(59);
    expect(body.specialization.name).toBe('Lekarz ogólny - konsultacja z receptą');
  });
 
  await test.step('We are handed over to the payment operator (tpay) and stop there', async () => {
    await expect(page).toHaveURL(/^https:\/\/secure\.tpay\.com\//, { timeout: 60_000 });
  });
 
  await test.step('Go back to the main page: our consultation is listed as unpaid', async () => {
    const planned = waitForPlannedList(page);
    await page.goto('/pl');
    // The main page's own list of upcoming consultations must contain OUR id.
    expect(await (await planned).text(), 'upcoming consultations should include ours').toContain(consultationId);
    await expect(page.getByText('Nieopłacona', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Macromax 500 mg 6 tabl.').first()).toBeVisible();
  });
 
  await test.step('Cancel our consultation (Anuluj -> Tak, odwołuję)', async () => {
    const cancelled = await cancelOwnConsultation(page, consultationId);
    expect(cancelled, `consultation ${consultationId} should be cancelled through the UI`).toBe(true);
    cancelledIds.add(consultationId);
  });
 
  await test.step('After reload, our consultation is no longer among the upcoming ones', async () => {
    const planned = waitForPlannedList(page);
    await page.goto('/pl');
    expect(await (await planned).text(), 'cancelled consultation must disappear from upcoming').not.toContain(
      consultationId,
    );
  });
});
 
test.describe('consents are mandatory', () => {
  for (const [index, missing] of CONSENTS.entries()) {
    test(`booking is blocked when consent "${missing.name}" is not confirmed`, async ({ page }) => {
      const bookingRequests: string[] = [];
      page.on('request', (request) => {
        if (request.method() === 'POST' && CONSULTATIONS_PATH.test(new URL(request.url()).pathname)) {
          bookingRequests.push(request.url());
        }
      });
 
      await openMacromaxConsultation(page);
      const { items, submit, errors } = consentBoxes(page);
 
      // Confirm every consent except the one under test.
      for (const [i, item] of items.entries()) {
        if (i !== index) await setChecked(item);
      }
      await expect(items[index]).not.toBeChecked();
 
      await submit.click();
 
      await expect(errors).toHaveCount(1);
      await expect(errors).toBeVisible();
      await expect(page).toHaveURL(/make-prescription-consultation/);
      expect(bookingRequests, 'no consultation may be created without all consents').toHaveLength(0);
    });
  }
 
  test('"Zaznacz wszystkie" confirms all consents', async ({ page }) => {
    await openMacromaxConsultation(page);
    const { selectAll, items, errors } = consentBoxes(page);
 
    await setChecked(selectAll);
    for (const item of items) await expect(item).toBeChecked();
    await expect(errors).toHaveCount(0);
  });
});
 
// ---------------------------------------------------------------- regression (known bug)
 
test.describe('regression', () => {
  const INVALID_CODE = 'TEST123';
 
  test('@known-bug Wizyta zdalna: nonexistent discount code shows a generic error instead of "code does not exist"', async ({ page }) => {
    // Known bug: the API answers 400 {"success": false, "message": "The code TEST123 does not exist."}
    // (English text, no error code), but the UI shows the generic
    // "Coś poszło nie tak, spróbuj ponownie później." instead of telling the user the code is wrong.
    // Deliberately NOT wrapped in test.fail(): it is red today and turns green after the fix.
    // Marked with @known-bug in the title; `npm run test:stable` skips it (see README).
 
    // Safety net: this test must never create a consultation on the shared account.
    // It stops on the summary page and never clicks "Opłać"; any booking request is blocked anyway.
    await page.route('**/api/v2/consultations', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    );
 
    // The widget keeps loading data after it appears (specializations, terms, check-price), and late
    // responses overwrite earlier clicks (seen in traces: "Jutro" and the slot click were undone).
    // So: wait for the initial price check, then retry each step until its visible effect is there.
    const widgetReady = page.waitForResponse(
      (r) => r.url().includes('/api/v2/consultations/check-price') && r.ok(),
    );
    await page.getByRole('button', { name: /Umów się$/ }).click();
    await page.getByText('Wizyta zdalna', { exact: true }).click();
    await expect(page).toHaveURL(/make-consultation/);
    await widgetReady;

    // "Jutro" always has slots; today's list can be empty late in the evening.
    // When selected, the button text changes to "Jutro, DD-MM-YYYY".
    await expect(async () => {
      await page.getByText(/^Jutro(, \d{2}-\d{2}-\d{4})?$/).click({ timeout: 5_000 });
      await expect(page.getByText(/^Jutro, \d{2}-\d{2}-\d{4}$/)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    // The slot button is <p>Umów za</p><span>39,00 PLN</span>: its text content has no space
    // ("Umów za39,00 PLN"), so match the button's accessible name instead.
    const summary = page.getByText('Twoja planowana wizyta');
    await expect(async () => {
      if (!(await summary.isVisible())) {
        await page.getByRole('button', { name: /^Umów za \d+([,.]\d{2})? PLN$/ }).first().click({ timeout: 5_000 });
      }
      await expect(summary).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });

    await page.getByText('Dodaj kod rabatowy', { exact: true }).click();
    await page.getByLabel('Podaj kod').or(page.locator('.fk-voucher-wrapper input')).first().fill(INVALID_CODE);
 
    const voucherResponse = page.waitForResponse(
      (r) => r.url().includes('/api/v2/assign-voucher') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Zrealizuj' }).click();
    const response = await voucherResponse;
 
    // The backend already reports the problem correctly.
    expect(response.status(), 'POST /api/v2/assign-voucher').toBe(400);
    expect((await response.json()).message).toContain('does not exist');
 
    // The bug: the UI should say the code is wrong or does not exist, not show the generic failure.
    // Accepts any wording of the fix, including the app's existing "Błędny kod rabatowy. Wpisz poprawny".
    await expect(page.getByText(/(błędny|nieprawidłowy|niepoprawny) kod|kod.*(nie istnieje|błędny|nieprawidłow|niepoprawn)/i)).toBeVisible({
      timeout: 5_000,
    });
    await expect(page.getByText('Coś poszło nie tak')).toHaveCount(0);
  });
});
