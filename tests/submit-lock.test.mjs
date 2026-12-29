import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = fs.readFileSync(path.join(ROOT, 'assets/js/submit-lock.js'), 'utf-8');

// A form as Netlify serves it: data-netlify and netlify-honeypot are stripped at deploy.
function servedForm({ valid }) {
  const button = { disabled: false, dataset: {}, textContent: 'Submit' };
  const classes = new Set(['needs-validation']);
  let onSubmit = null;
  return {
    button,
    classes,
    matches: (selector) => selector.split(',').some((part) => {
      const cls = part.trim().match(/^form\.([\w-]+)$/);
      return !!cls && classes.has(cls[1]);
    }),
    classList: { add: (c) => classes.add(c) },
    checkValidity: () => valid,
    querySelector: (selector) => (selector.includes('submit') ? button : null),
    addEventListener: (type, fn) => { if (type === 'submit') onSubmit = fn; },
    submit() {
      const event = { sent: true, preventDefault() { this.sent = false; }, stopPropagation() {} };
      if (onSubmit) onSubmit(event);
      return event.sent;
    },
  };
}

function load(form) {
  const document = {
    addEventListener: (type, fn) => fn(),
    querySelectorAll: (selector) => (form.matches(selector) ? [form] : []),
  };
  vm.runInNewContext(SCRIPT, { document, setTimeout: () => {} });
  return form;
}

describe('submit-lock on forms as Netlify serves them', () => {
  it('does not send a form with required fields missing', () => {
    const form = load(servedForm({ valid: false }));
    expect(form.submit()).toBe(false);
    expect(form.classes.has('was-validated')).toBe(true);
  });

  it('sends a complete form once, even when submitted twice', () => {
    const form = load(servedForm({ valid: true }));
    expect(form.submit()).toBe(true);
    expect(form.button.disabled).toBe(true);
    expect(form.submit()).toBe(false);
  });

  it('covers every Netlify form in the page sources', () => {
    const pages = ['index.html', 'contact.html', 'financing.html'];
    const forms = pages.flatMap((page) =>
      fs.readFileSync(path.join(ROOT, page), 'utf-8').match(/<form[^>]*data-netlify="true"[^>]*>/g) || []);
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(form).toMatch(/class="[^"]*\bneeds-validation\b/);
  });
});
