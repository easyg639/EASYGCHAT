const form = document.querySelector('#auth-form');

async function getCsrfToken() {
  const response = await fetch('/api/auth/csrf');
  if (!response.ok) throw new Error('Could not start a secure session. Refresh and try again.');
  return (await response.json()).token;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  const errorBox = document.querySelector('#form-error');
  button.disabled = true;
  errorBox.textContent = '';
  const payload = Object.fromEntries(new FormData(form));
  try {
    const token = await getCsrfToken();
    const response = await fetch(`/api/auth/${form.dataset.action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Unable to continue.');
    window.location.assign('/');
  } catch (error) {
    errorBox.textContent = error.message;
    button.disabled = false;
  }
});
