export function demoSpend(id:string,price:number,item:string){
  const key='hyt.wallet.'+id
  const d=JSON.parse(localStorage.getItem(key)||'null')??{balance:350,recent:[]}
  if(!Number.isSafeInteger(price)||d.balance<price)throw Error('Не хватает монет. Пополните демо-кошелёк.')
  d.balance-=price
  d.recent.unshift({id:crypto.randomUUID(),item,at:Date.now(),delta:-price})
  localStorage.setItem(key,JSON.stringify(d))
  window.dispatchEvent(new Event('wallet-change'))
}
