type StudentKey = {displayName:string; studentCode:string; hasSingleSurname:boolean};
const alphabet = new Intl.Collator('es',{sensitivity:'accent'});

export function compareStudents(a:StudentKey,b:StudentKey) {
  return Number(b.hasSingleSurname)-Number(a.hasSingleSurname) ||
    alphabet.compare(a.displayName,b.displayName) || a.studentCode.localeCompare(b.studentCode);
}
