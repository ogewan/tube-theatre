// Keyboard shortcuts (chrome://extensions/shortcuts). Each press opens a
// short-lived connection, sends one command and closes, so nothing stays
// running between presses.
import { connect, loadPairing } from './client.js';

chrome.commands.onCommand.addListener(async (command) => {
  if (!['toggle', 'next', 'prev'].includes(command)) return;
  const pairing = await loadPairing();
  if (!pairing) return;
  await new Promise((resolve) => {
    const timer = setTimeout(done, 4000);
    const connection = connect(pairing, {
      onOpen: () => connection.send(command).then(done, done),
      onClose: done,
    });
    function done() {
      clearTimeout(timer);
      connection.close();
      resolve();
    }
  });
});
