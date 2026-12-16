export const readQueueStorage = `(async () => {
  const session = await chrome.storage.session.get(null);
  const records = await new Promise((resolve, reject) => {
    const opening = indexedDB.open('applypilot-documents', 2);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction('applicationQueue', 'readonly');
      const request = tx.objectStore('applicationQueue').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => db.close();
    };
  });
  return { ...session, ...Object.fromEntries(records.map(({ key, value }) => [key, value])) };
})()`;
