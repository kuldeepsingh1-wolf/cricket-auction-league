'use strict';

const BAT = 'Batsman', BOWL = 'Bowler', AR = 'All-rounder', WK = 'Wicketkeeper';

// [name, country code, role, base price (lakh), batting rating, bowling rating]
const RAW = [
  ['Virat Kohli', 'IND', BAT, 200, 95, 20],
  ['Rohit Sharma', 'IND', BAT, 200, 91, 15],
  ['Shubman Gill', 'IND', BAT, 150, 88, 10],
  ['Suryakumar Yadav', 'IND', BAT, 175, 92, 10],
  ['Yashasvi Jaiswal', 'IND', BAT, 150, 86, 10],
  ['Shreyas Iyer', 'IND', BAT, 125, 82, 10],
  ['Jasprit Bumrah', 'IND', BOWL, 200, 25, 97],
  ['Mohammed Shami', 'IND', BOWL, 150, 22, 88],
  ['Mohammed Siraj', 'IND', BOWL, 125, 20, 85],
  ['Kuldeep Yadav', 'IND', BOWL, 125, 25, 86],
  ['Yuzvendra Chahal', 'IND', BOWL, 100, 20, 83],
  ['Arshdeep Singh', 'IND', BOWL, 100, 18, 84],
  ['Hardik Pandya', 'IND', AR, 200, 84, 80],
  ['Ravindra Jadeja', 'IND', AR, 175, 78, 85],
  ['Axar Patel', 'IND', AR, 125, 72, 80],
  ['Ravichandran Ashwin', 'IND', AR, 100, 62, 82],
  ['Rishabh Pant', 'IND', WK, 200, 89, 5],
  ['KL Rahul', 'IND', WK, 175, 87, 5],
  ['MS Dhoni', 'IND', WK, 150, 80, 5],
  ['Sanju Samson', 'IND', WK, 125, 83, 5],
  ['Ishan Kishan', 'IND', WK, 100, 78, 5],
  ['Pat Cummins', 'AUS', BOWL, 200, 45, 94],
  ['Mitchell Starc', 'AUS', BOWL, 175, 35, 92],
  ['Josh Hazlewood', 'AUS', BOWL, 125, 20, 89],
  ['Adam Zampa', 'AUS', BOWL, 100, 15, 82],
  ['Travis Head', 'AUS', BAT, 150, 90, 30],
  ['David Warner', 'AUS', BAT, 150, 87, 5],
  ['Steve Smith', 'AUS', BAT, 125, 83, 10],
  ['Glenn Maxwell', 'AUS', AR, 150, 86, 70],
  ['Marcus Stoinis', 'AUS', AR, 100, 78, 70],
  ['Mitchell Marsh', 'AUS', AR, 100, 80, 68],
  ['Jos Buttler', 'ENG', WK, 200, 92, 0],
  ['Phil Salt', 'ENG', WK, 100, 84, 0],
  ['Jonny Bairstow', 'ENG', WK, 125, 82, 0],
  ['Ben Stokes', 'ENG', AR, 200, 85, 82],
  ['Sam Curran', 'ENG', AR, 125, 72, 78],
  ['Moeen Ali', 'ENG', AR, 100, 75, 72],
  ['Jofra Archer', 'ENG', BOWL, 150, 30, 91],
  ['Harry Brook', 'ENG', BAT, 125, 85, 10],
  ['Quinton de Kock', 'RSA', WK, 150, 88, 0],
  ['Heinrich Klaasen', 'RSA', WK, 150, 90, 0],
  ['Kagiso Rabada', 'RSA', BOWL, 175, 30, 92],
  ['Anrich Nortje', 'RSA', BOWL, 100, 15, 86],
  ['David Miller', 'RSA', BAT, 100, 83, 5],
  ['Aiden Markram', 'RSA', BAT, 100, 80, 40],
  ['Kane Williamson', 'NZL', BAT, 150, 84, 20],
  ['Trent Boult', 'NZL', BOWL, 150, 25, 90],
  ['Andre Russell', 'WIN', AR, 150, 87, 78],
  ['Sunil Narine', 'WIN', AR, 125, 70, 88],
  ['Nicholas Pooran', 'WIN', WK, 125, 86, 0],
  ['Rashid Khan', 'AFG', BOWL, 200, 55, 95],
  ['Babar Azam', 'PAK', BAT, 175, 89, 5],
  ['Shaheen Afridi', 'PAK', BOWL, 150, 20, 90],
  ['Mohammad Rizwan', 'PAK', WK, 125, 84, 0],
  ['Wanindu Hasaranga', 'SRI', AR, 100, 60, 84],
  ['Shakib Al Hasan', 'BAN', AR, 100, 74, 82]
];

const COUNTRY_NAMES = {
  IND: 'India', AUS: 'Australia', ENG: 'England', RSA: 'South Africa', NZL: 'New Zealand',
  WIN: 'West Indies', AFG: 'Afghanistan', PAK: 'Pakistan', SRI: 'Sri Lanka', BAN: 'Bangladesh',
  ZIM: 'Zimbabwe', NEP: 'Nepal', IRE: 'Ireland'
};

const PLAYERS = RAW.map((r, i) => ({
  id: i + 1,
  name: r[0],
  countryCode: r[1],
  country: COUNTRY_NAMES[r[1]],
  role: r[2],
  basePrice: r[3],
  bat: r[4],
  bowl: r[5]
}));

/** Fresh, mutable copies of the pool for a new auction. */
function buildPool() {
  return PLAYERS.map(p => ({ ...p, status: 'available', price: 0, teamId: null }));
}

module.exports = { PLAYERS, buildPool, ROLES: [BAT, BOWL, AR, WK], COUNTRY_NAMES };
