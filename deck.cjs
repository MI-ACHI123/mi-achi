function draw(banks, modes, total, randomInt) {
  const deck = [];
  const used = new Set();
  const groups = modes.map(mode => {
    const bank = banks[mode];
    return bank.questions.map(q => ({ q, category: bank.title }));
  });
  while (deck.length < total && groups.length) {
    const order = groups.slice();
    while (order.length && deck.length < total) {
      const [group] = order.splice(randomInt(order.length), 1);
      const [card] = group.splice(randomInt(group.length), 1);
      if (!group.length) groups.splice(groups.indexOf(group), 1);
      if (!used.has(card.q)) {
        used.add(card.q);
        deck.push(card);
      }
    }
  }
  return deck;
}
module.exports = draw;
