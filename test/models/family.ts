import { glue } from "../../src";

export const name = glue((_state, data: string) => `蓝色的${data}`, '张三');

export const age = glue((_state, data: number) => 10 * data, 10);


export const papa = glue((state: any, data: any) => {
  return {
    ...state,
    ...data,
  }
}, {
  name: 'papa`s name',
  age: 'papa`s age',
  job: '法官'
});

export const mama = glue((state: any, data: any) => {

  return {
    ...state,
    ...data,
  }
}, {
  name: 'mama`s name',
  age: 'mama`s age',
  job: '律师'
});

export const pets = glue((state: any, data: any) => {
  return {
    ...state,
    ...data,
  }
}, {
  name: 'pets`s name',
  age: 'pets`s age'
});
