const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

test('login and registration pages include Google and Facebook social-auth controls', () => {
  for (const page of ['login.html', 'register.html']) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    assert.match(html, /OR CONTINUE WITH/);
    assert.match(html, /data-social-auth="google"/);
    assert.match(html, /Continue with Google/);
    assert.match(html, /data-social-auth="facebook"/);
    assert.match(html, /Continue with Facebook/);
    assert.match(html, /assets\/js\/social-auth-ui\.js/);
  }
});

test('social-auth frontend explicitly reports that OAuth is not configured yet', () => {
  const js = fs.readFileSync(path.join(root, 'assets/js/social-auth-ui.js'), 'utf8');
  assert.match(js, /not active yet/);
  assert.doesNotMatch(js, /client_secret|service_role/i);
});
