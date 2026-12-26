import hat from '../assets/order/hat.png'
import face from '../assets/order/face.png'
import back from '../assets/order/back.png'
import tail from '../assets/order/tail.png'
import float from '../assets/order/float.png'
import set from '../assets/order/set.png'

const previews:Record<string,string>={hat,face,back,tail,float,set}

export function ShopArt({kind}:{kind:string}){
  return <img src={previews[kind]} alt="" width={72} height={72}/>
}
