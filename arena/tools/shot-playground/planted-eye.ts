import type {Vector3} from 'three';

export type BrakeCurve={seconds:number;maxMetres:number;travel:number[]};

export function brakingEye(eye:Vector3,velocity:Vector3,age:number,curve:BrakeCurve,stopShortOf?:Vector3){
  const speed=velocity.length();if(!(speed>.1&&age>0))return eye;
  const direction=velocity.clone().divideScalar(speed);
  let distance=curve.maxMetres;
  if(stopShortOf){
    const ray=stopShortOf.clone().sub(eye),ahead=ray.dot(direction);
    // Leave room to pan when the recording holds the round at its last sampled position.
    distance=Math.min(distance,.5*(ahead>0?ahead:ray.length()));}
  if(eye.y*direction.y<0)distance=Math.min(distance,-.85*eye.y/direction.y);
  const duration=Math.min(curve.seconds,2*distance/speed);if(!(duration>0))return eye;
  const last=curve.travel.length-1,at=Math.min(1,age/duration)*last,i=Math.floor(at);
  const travel=curve.travel[i]+(curve.travel[Math.min(i+1,last)]-curve.travel[i])*(at-i);
  return eye.clone().addScaledVector(velocity,travel*duration);
}
