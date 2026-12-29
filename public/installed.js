const WHY = {
  denied: 'You closed the permission screen, so nothing was installed.',
  expired: 'The install link was already used or too old. Start again from the marketplace.',
  state: 'We could not confirm that this install started in your browser. Start again, and allow cookies for this site.',
  client: 'The app’s own sign-in details are wrong. Please contact support.',
  link: 'The install link is not set up yet. Install the app from the marketplace instead.',
  failed: 'Your CRM did not finish the install. Try again in a minute.',
};
const why = WHY[new URLSearchParams(location.search).get('error')];
if (why) {
  document.title = 'Not installed'; document.getElementById('title').textContent = 'Not installed';
  document.getElementById('text').textContent = why; document.getElementById('link').textContent = 'See how to install';
  document.getElementById('link').href = '/docs#install';
}
