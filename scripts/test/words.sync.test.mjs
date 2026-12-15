/* v1.64.0 The rename filter in firebase-init.js is a copy of the desk's
   (worker/league.js cleanWords). This fails if the two lists drift, and
   checks the copy refuses and allows the same names.
     node scripts/test/words.sync.test.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanWords } from '../../worker/league.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const W = fs.readFileSync(path.join(ROOT, 'worker/league.js'), 'utf8');
const F = fs.readFileSync(path.join(ROOT, 'firebase-init.js'), 'utf8');
const list = (src, name) => { const m = src.match(new RegExp('const ' + name + ' = (\\[[\\s\\S]*?\\]);')); return m ? JSON.stringify(eval(m[1])) : null; };
const leet = (src, name) => { const m = src.match(new RegExp('const ' + name + ' = (\\{[^}]*\\});')); return m ? JSON.stringify(eval('(' + m[1] + ')')) : null; };
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
ok('the ANYWHERE list matches the desk', list(W, 'ANYWHERE') && list(W, 'ANYWHERE') === list(F, 'NAME_ANYWHERE'));
ok('the WORD list matches the desk', list(W, 'WORD') && list(W, 'WORD') === list(F, 'NAME_WORD'));
ok('the disguise table matches the desk', leet(W, 'LEET') && leet(W, 'LEET') === leet(F, 'NAME_LEET'));
ok('the real-names list matches the desk', list(W, 'NAME_OK') && list(W, 'NAME_OK') === list(F, 'NAME_OK'));
ok('the worst-words list matches the desk', list(W, 'WORST') && list(W, 'WORST') === list(F, 'NAME_WORST'));
const body = F.match(/function nameIsClean\(text\) \{[\s\S]*?\n\}/)[0];
const pre = ['NAME_ANYWHERE', 'NAME_WORD', 'NAME_LEET', 'NAME_OK', 'NAME_WORST'].map(n => F.match(new RegExp('const ' + n + ' = [\\s\\S]*?;\\n'))[0]).join('');
const nameIsClean = new Function(pre + body + '\nreturn nameIsClean;')();
const names = ['Lee', 'Class of 99', 'Leroy Jenkins', 'Sh1t Head', 'f.u.c.k', 'Big Ass', 'Cassie', 'Coach K', 'a$$hole', 'Hoe Down', 'Tito',
  /* v1.86.0 Fable's list: real names that formed a word across the space */
  'Chris Luther', 'Travis Lutz', 'Matt Watson', 'Matt Watkins', 'Josh Itzkowitz', 'Curtis Hite', 'Wes Hitt', 'Jess Hitchens', 'Thomas Hitomi', 'Pat Wankel',
  'F U C K', 'Sh it', 'Kick-Ass', 'b!tch', 'Dickhead Dan',
  /* v1.86.0 review: split disguises, accents, and real names */
  'Fuc k', 'Nig ger', 'Hit ler', 'Mo Fuc Ker', 'f\u00fcck', 'Yamashita', 'Shitara', 'Nazir', 'Slutsky', 'Wan Kwok',
  'n igger', 'hi tler', 'fa ggot', 'T Watson', 'S Hite', 'Harshit Patel', 'Hilary Swank'];
const diff = names.filter(n => nameIsClean(n) !== cleanWords(n));
ok('the copy refuses and allows the same names as the desk', diff.length === 0, diff.join(', '));
ok('and it refuses what it should', !nameIsClean('Sh1t Head') && !nameIsClean('Big Ass') && nameIsClean('Class of 99') && nameIsClean('Cassie'));
ok('ordinary first and last names pass (Fable\'s list)', ['Chris Luther', 'Travis Lutz', 'Matt Watson', 'Matt Watkins', 'Josh Itzkowitz', 'Curtis Hite', 'Wes Hitt', 'Jess Hitchens', 'Thomas Hitomi', 'Pat Wankel'].every(n => nameIsClean(n) && cleanWords(n)));
ok('a word split in two, or with an accent, is refused', ['Fuc k', 'Shi t', 'Bit ch', 'Nig ger', 'Hit ler', 'Pus sy', 'Wh ore', 'Mo Fuc Ker', 'f\u00fcck'].every(n => !nameIsClean(n) && !cleanWords(n)));
ok('real names that hold a listed word pass', ['Yamashita', 'Kinoshita', 'Matsushita', 'Shitara', 'Nazir', 'Nazim', 'Slutsky', 'Pornchai'].every(n => nameIsClean(n) && cleanWords(n)));
ok('words split into short pieces are still refused', ['F U C K', 'Sh it', 'f.u.c.k', 'Kick-Ass', 'a$$hole', 'S H I T head'].every(n => !nameIsClean(n) && !cleanWords(n)));
ok('setMyName runs the filter before asking the desk (which runs it again)', /if \(!nameIsClean\(name\)\) throw[\s\S]{0,900}await desk\('POST', '\/name'/.test(F));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
