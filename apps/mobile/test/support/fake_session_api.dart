import 'package:dio/dio.dart';
import 'package:skill_platform/api.dart';

typedef FakeResponse = Future<Response<Object?>> Function(RequestOptions);

Dio fakeDio(FakeResponse respond) {
  final dio = Dio();
  dio.interceptors.add(
    InterceptorsWrapper(
      onRequest: (request, handler) async {
        try {
          handler.resolve(await respond(request));
        } on DioException catch (error) {
          handler.reject(error);
        } catch (error, stackTrace) {
          handler.reject(
            DioException(
              requestOptions: request,
              error: error,
              stackTrace: stackTrace,
            ),
          );
        }
      },
    ),
  );
  return dio;
}

Response<Object?> success(RequestOptions request, Record data) =>
    Response(requestOptions: request, data: {'code': 0, 'data': data});

DioException rejected(RequestOptions request, int statusCode) =>
    DioException.badResponse(
      requestOptions: request,
      response: Response(requestOptions: request, statusCode: statusCode),
      statusCode: statusCode,
    );

Record sessionData(String version) => {
  'user_id': '42',
  'access_token': 'access-$version',
  'refresh_token': 'refresh-$version',
};
