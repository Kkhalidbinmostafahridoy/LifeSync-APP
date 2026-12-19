export const LIFE_QUOTES: readonly string[] = [
  'Life is a journey, not a destination.',
  'Every sunrise brings a new opportunity.',
  'Small steps create big changes.',
  'Believe in yourself and keep moving forward.',
  'Every challenge teaches us something.',
  "Your future begins with today's choices.",
  'Never stop learning and growing.',
  'Success starts with consistency.',
  'Be patient with your progress.',
  'Every moment is a chance to begin again.',
  'Dreams become reality through action.',
  'Your mindset shapes your journey.',
  'Happiness begins with gratitude.',
  'Make every day meaningful.',
  'Growth begins outside your comfort zone.',
  'Stay focused on what truly matters.',
  'Every failure is a lesson in disguise.',
  'Keep going, even when progress feels slow.',
  'Time is precious, use it wisely.',
  'A positive mind creates new possibilities.',
  'Be stronger than your excuses.',
  'Your efforts today build your tomorrow.',
  'Choose progress over perfection.',
  'Kindness makes life more beautiful.',
  'Great things take time.',
  'Turn your struggles into strength.',
  'Every day is another chance to improve.',
  'Trust the process and keep believing.',
  'Make your life a story worth telling.',
  'Live with purpose, grow with passion.',
] as const;

export function getNextQuoteIndex(currentIndex: number, total = LIFE_QUOTES.length): number {
  if (total <= 0) return 0;
  return (currentIndex + 1) % total;
}
