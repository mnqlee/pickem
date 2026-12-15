/* PRIVACY AND TERMS, in one place (v1.70.0, Fable's list n19).

   The Profile sheet (index.html, psLegal) and the stand-alone page linked
   from the sign-in screen (privacy.html) both draw from this file, so the
   two can never say different things. Plain English on purpose.

   DRAFT WORDING: Lee's own plain-English draft, not legal advice. It gets
   one look from an attorney before strangers use the app (Launch Plan,
   item 03).

   CONTACT is a stand-in until the new domain is bought and the app is
   renamed (Lee, Nov 27 2026). Change it here and nowhere else. */
export const CONTACT = 'help@nflweeklypickem.com';
export const UPDATED = 'December 2026';

export const PRIVACY = [
  ['What we keep', 'Your name, email, picks, tiebreakers, scores and alert settings. Plus how long each screen is open, with no name attached. Nothing else.'],
  ['Who sees it', 'Your league sees your name, and your picks once each game kicks off. Never your email. Commissioners see who has picked, never what they picked.'],
  ['Our promise', 'No ads. No selling or sharing your data. No tracking.'],
  ['How long we keep it', 'Until you delete your account. Then your name and email are removed from every league. Past scores stay as a former player.'],
  ['Questions', 'Write to ' + CONTACT + '.'],
];

export const TERMS = [
  ['Free to play', 'No money is paid or won through the app.'],
  ['Play fair', 'One account per person, and one name per league. We can remove any name or league that is not appropriate.'],
  ['Scores', 'Pulled live from ESPN public game data. Live times and scores can lag, and are always corrected when the final is in.'],
  ['Not the NFL', 'Not affiliated with the NFL or any team.'],
  ['Changes', 'If these terms change, the app will say so.'],
];

/* HTML for one list, escaped, for both the sheet and the page. */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const render = list => list.map(([h, p]) => `<div class="lg-sec"><h4>${esc(h)}</h4><p>${esc(p)}</p></div>`).join('');
